import type { Database as SqliteDatabase } from "bun:sqlite";

import { SkipFurtherHooksError } from "@hocuspocus/common";
import { Database } from "@hocuspocus/extension-database";
import * as Y from "yjs";

import { logAbuseEvent } from "@/lib/security/abuse-log";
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

type SqlitePersistenceOptions = {
  /** Checked before every write with the encoded Yjs state size. */
  canStore: (documentName: string, sizeBytes: number) => GuardrailDecision;
  /** Runs after the state has been written. */
  onStored: (documentName: string, sizeBytes: number) => void;
};

/**
 * Whether an encoded state loads into a fresh document. A state that
 * throws would brick the document: every reload and every fresh client's
 * sync step 2 would throw. Measured on a struct-heavy document at the
 * 2 MiB cap: about 20 ms (bulk text: under 1 ms); stores are debounced.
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
 * Hocuspocus fetch/store persistence on a caller-owned SQLite handle.
 *
 * A denied store throws `SkipFurtherHooksError`: Hocuspocus v4 keeps a
 * document in memory after any other `onStoreDocument` error (to avoid data
 * loss), which would pin rejected documents in RAM. The skip error ends the
 * hook chain and lets the document unload once its last client leaves.
 *
 * A state that wouldn't load is never stored (defence in depth behind the
 * document guard): the previously stored state stays, and the refusal is
 * logged as `document_store_refused_unloadable`.
 */
export function createSqlitePersistence(
  db: SqliteDatabase,
  { canStore, onStored }: SqlitePersistenceOptions,
): Database {
  db.exec(DOCUMENTS_SCHEMA);
  const selectState = db.prepare<{ data: Uint8Array }, [string]>(
    'SELECT data FROM "documents" WHERE name = ?',
  );
  const upsertState = db.prepare(`
    INSERT INTO "documents" ("name", "data") VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET data = excluded.data
  `);

  return new Database({
    async fetch({ documentName }) {
      return selectState.get(documentName)?.data ?? null;
    },
    async store({ documentName, state }) {
      const decision = canStore(documentName, state.byteLength);
      if (!decision.allowed) {
        throw new SkipFurtherHooksError(decision.reason);
      }
      if (!stateLoads(state)) {
        logAbuseEvent("document_store_refused_unloadable", {
          documentName,
          sizeBytes: state.byteLength,
        });
        throw new SkipFurtherHooksError("document_unloadable");
      }
      upsertState.run(documentName, state);
      onStored(documentName, state.byteLength);
    },
  });
}
