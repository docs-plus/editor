import type { Database as SqliteDatabase } from "bun:sqlite";

import { SkipFurtherHooksError } from "@hocuspocus/common";
import { Database } from "@hocuspocus/extension-database";
import * as Y from "yjs";

import { logAbuseEvent } from "@/lib/security/abuse-log";
import {
  encodeGuardCollected,
  restoreGuardCollected,
} from "@/lib/security/collected-plants";
import { markPendingRewritten } from "@/lib/security/sync-step2-pending";
import type { GuardrailDecision } from "@/lib/security/ws-guardrails";

/**
 * Same table as `@hocuspocus/extension-sqlite` (v3 and v4), so existing
 * `db.sqlite` files load unchanged.
 */
export const DOCUMENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS "documents" (
    "name" varchar(255) NOT NULL,
    "data" blob NOT NULL,
    UNIQUE(name)
  )
`;

/**
 * Clocks the guard collected itself, per document (#421,
 * `collected-plants.ts`), kept beside the state so they outlive an unload
 * and a restart. A row goes with its document: every path that deletes a
 * `documents` row (closes, the retention purge, shares) deletes it too. A
 * path that writes a `documents` row without it (a share restore) loses
 * those clocks: they then count as possible plants (fails closed).
 */
export const GUARD_COLLECTED_SCHEMA = `
  CREATE TABLE IF NOT EXISTS "guard_collected_runs" (
    "name" varchar(255) NOT NULL PRIMARY KEY,
    "data" blob NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS "guard_collected_runs_follow_documents"
  AFTER DELETE ON "documents"
  BEGIN
    DELETE FROM "guard_collected_runs" WHERE name = old.name;
  END;
`;

type SqlitePersistenceOptions = {
  /** Checked before every write with the encoded Yjs state size. */
  canStore: (documentName: string, sizeBytes: number) => GuardrailDecision;
  /** Runs after the state has been written. */
  onStored: (documentName: string, sizeBytes: number) => void;
};

/**
 * Whether an encoded state loads into a fresh document. A state that
 * throws would brick the document: every reload and every fresh client's
 * sync step 2 would throw. Cost, measured: about 40–60 ms at the 2 MiB cap
 * for the worst shape (alternating single-character edits by two clients,
 * measured in review), about 20 ms for a typical struct-heavy document,
 * under 1 ms for bulk text; stores are debounced.
 */
export function stateLoads(state: Uint8Array): boolean {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return true;
  } catch {
    return false;
  } finally {
    doc.destroy();
  }
}

/**
 * The document's state without the structs and deletions Yjs holds
 * pending. A poisoned update lives only there; everything integrated,
 * honest edits made after it included, is kept.
 */
function encodeWithoutPending(document: Y.Doc): Uint8Array {
  const { store } = document;
  const { pendingStructs, pendingDs } = store;
  store.pendingStructs = null;
  store.pendingDs = null;
  try {
    return Y.encodeStateAsUpdate(document);
  } finally {
    store.pendingStructs = pendingStructs;
    store.pendingDs = pendingDs;
  }
}

/** One log line per document per hour for each store-time event. */
const STORE_LOG_WINDOW_MS = 60 * 60 * 1000;

/**
 * Hocuspocus fetch/store persistence on a caller-owned SQLite handle.
 *
 * A denied store throws `SkipFurtherHooksError`: Hocuspocus v4 keeps a
 * document in memory after any other `onStoreDocument` error (to avoid data
 * loss), which would pin rejected documents in RAM. The skip error ends the
 * hook chain and lets the document unload once its last client leaves.
 *
 * A state that wouldn't load is never stored (defence in depth behind the
 * document guard). The state without Yjs's pending structs is stored
 * instead when it loads (`document_store_dropped_pending`), and the live
 * document drops them too, so fresh clients sync cleanly and honest edits
 * made after the poison are kept. Only if that fails too does the
 * previously stored state stay (`document_store_refused_unloadable`).
 * Each is logged at most once per document per hour.
 */
export function createSqlitePersistence(
  db: SqliteDatabase,
  { canStore, onStored }: SqlitePersistenceOptions,
): Database {
  db.exec(DOCUMENTS_SCHEMA);
  db.exec(GUARD_COLLECTED_SCHEMA);
  const selectState = db.prepare<{ data: Uint8Array }, [string]>(
    'SELECT data FROM "documents" WHERE name = ?',
  );
  const upsertState = db.prepare(`
    INSERT INTO "documents" ("name", "data") VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET data = excluded.data
  `);
  const selectRuns = db.prepare<{ data: Uint8Array }, [string]>(
    'SELECT data FROM "guard_collected_runs" WHERE name = ?',
  );
  const upsertRuns = db.prepare(`
    INSERT INTO "guard_collected_runs" ("name", "data") VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET data = excluded.data
  `);
  /** The state and the guard's runs, written together. */
  const write = db.transaction(
    (documentName: string, state: Uint8Array, runs: Uint8Array | null) => {
      upsertState.run(documentName, state);
      if (runs) upsertRuns.run(documentName, runs);
    },
  );

  const logged = new Map<string, number>();
  const logOncePerHour = (
    event: string,
    documentName: string,
    sizeBytes: number,
  ) => {
    const key = `${event}\0${documentName}`;
    const now = Date.now();
    if (
      now - (logged.get(key) ?? Number.NEGATIVE_INFINITY) <
      STORE_LOG_WINDOW_MS
    )
      return;
    logged.set(key, now);
    logAbuseEvent(event, { documentName, sizeBytes });
  };

  return new Database({
    async fetch({ documentName, document }) {
      const runs = selectRuns.get(documentName)?.data;
      if (runs) restoreGuardCollected(document, runs);
      return selectState.get(documentName)?.data ?? null;
    },
    async store({ documentName, state, document }) {
      const decision = canStore(documentName, state.byteLength);
      if (!decision.allowed) {
        throw new SkipFurtherHooksError(decision.reason);
      }
      let stored: Uint8Array = state;
      if (!stateLoads(state)) {
        const cleaned = encodeWithoutPending(document);
        if (!stateLoads(cleaned)) {
          logOncePerHour(
            "document_store_refused_unloadable",
            documentName,
            state.byteLength,
          );
          throw new SkipFurtherHooksError("document_unloadable");
        }
        // The poison lived only in the pending structs: drop them here too,
        // so fresh clients sync cleanly from the live document.
        document.store.pendingStructs = null;
        document.store.pendingDs = null;
        markPendingRewritten(document);
        logOncePerHour(
          "document_store_dropped_pending",
          documentName,
          state.byteLength,
        );
        stored = cleaned;
      }
      write(documentName, stored, encodeGuardCollected(document));
      onStored(documentName, stored.byteLength);
    },
  });
}
