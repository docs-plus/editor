/**
 * `IdbSecretStore` (W10; web library §2.2, §8.2; `lib/platform/secret-store.ts`):
 * the web library's `remotes` store, which says which share a document
 * syncs with, its role and persisted sync state, and holds the share's
 * secrets. It is the web half of what desktop keeps in its storage
 * worker's `remotes` table (`desktop/storage/engine/remotes.ts`), with the
 * same checks.
 *
 * - **Unencrypted** (§8.2): any key would sit on the same origin, so
 *   encrypting would be theatre, and a non-extractable `CryptoKey` can't
 *   serve as a bearer token. `protection()` says so.
 * - **Never exported** (D5): `library.json` and the backup zip carry no
 *   secret (`lib/library-format/fields.ts` lists no `remotes` column).
 * - **Purge deletes them** with the document (`IdbDocumentIndex`'s purge
 *   covers `remotes`), and Stop sharing or Keep as Local deletes the row.
 * - Secrets are never logged or put in an error; row reads
 *   ({@link IdbSecretStore.getRemote}) never return them.
 *
 * Rows are snake_case like every library store; the share client
 * (`lib/sharing/share-client.ts`) reads them through {@link idbShareLibrary}.
 */
import { DocStoreError } from "@/lib/platform/doc-store";
import type {
  SecretKind,
  SecretProtection,
  SecretStore,
} from "@/lib/platform/secret-store";
import type {
  PutRemote,
  RemoteRole,
  RemoteRow,
  RemoteStatus,
  ShareLibrary,
  StoredSecrets,
} from "@/lib/sharing/share-client";
import { isShareId } from "@/lib/sharing/share-name";

import type { LibraryDb } from "./library-db";
import { type DocRow, STORES } from "./library-schema";

/** A `remotes` row as IndexedDB stores it. */
export type RemoteRecord = {
  doc_id: string;
  server: string;
  share_id: string;
  role: RemoteRole;
  status: RemoteStatus;
  status_reason: string | null;
  edit_secret: Uint8Array | null;
  view_secret: Uint8Array | null;
  owner_secret: Uint8Array | null;
  created_at: number;
  modified_at: number;
  /**
   * (Q2) The person saved this share's stop-sharing key (`saved`), or saved
   * the key of a share a reset has since replaced (`stale`): Manage
   * sharing then offers the new key. Absent: never saved.
   */
  stop_key?: StopKeyState;
};

/** Whether a share's stop-sharing key was saved (web library §8.3). */
export type StopKeyState = "saved" | "stale";

/** The reasons `paused` and `ended` rows carry, as desktop stores them. */
const REASONS: Readonly<Record<RemoteStatus, readonly string[] | null>> = {
  pending: null,
  live: null,
  view_only: null,
  removed: null,
  paused: ["too_large", "update_needed", "refused", "comments_full"],
  ended: ["stopped", "link_reset", "expired", "not_found"],
};

/** Secret lengths: `e` and the owner secret 16 bytes, `view` 32. */
const SECRET_LENGTH: Readonly<Record<SecretKind, number>> = {
  edit: 16,
  owner: 16,
  view: 32,
};

const COLUMN: Readonly<
  Record<SecretKind, "edit_secret" | "view_secret" | "owner_secret">
> = {
  edit: "edit_secret",
  view: "view_secret",
  owner: "owner_secret",
};

/** An origin only: scheme, host and an optional port. */
const SERVER =
  /^wss?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(:\d{1,5})?$/i;

const invalid = (message: string) =>
  new DocStoreError("invalid_argument", message);

function checkStatus(status: unknown, reason: unknown): void {
  if (typeof status !== "string" || !Object.hasOwn(REASONS, status))
    throw invalid("bad remote status");
  const allowed = REASONS[status as RemoteStatus];
  const ok =
    allowed === null
      ? reason === null
      : typeof reason === "string" && allowed.includes(reason);
  if (!ok) throw invalid("bad remote status reason");
}

function checkSecret(kind: SecretKind, secret: unknown): void {
  if (secret === null) return;
  if (
    !(secret instanceof Uint8Array) ||
    secret.byteLength !== SECRET_LENGTH[kind]
  )
    throw invalid("bad secret");
}

function checkInput(input: PutRemote): void {
  if (typeof input.server !== "string" || !SERVER.test(input.server))
    throw invalid("bad server");
  if (typeof input.shareId !== "string" || !isShareId(input.shareId))
    throw invalid("bad share id");
  if (input.role !== "edit" && input.role !== "view") throw invalid("bad role");
  checkStatus(input.status, input.statusReason);
  checkSecret("edit", input.secrets.edit);
  checkSecret("view", input.secrets.view);
  checkSecret("owner", input.secrets.owner);
  const { edit, view, owner } = input.secrets;
  if (input.role === "view" && (edit !== null || owner !== null))
    throw invalid("a view role holds no edit or owner secret");
  if (input.role === "edit" && edit === null)
    throw invalid("an edit role needs its secret");
  if (input.role === "view" && view === null)
    throw invalid("a view role needs its secret");
}

function toRow(record: RemoteRecord): RemoteRow {
  return {
    docId: record.doc_id,
    server: record.server,
    shareId: record.share_id,
    role: record.role,
    owner: record.owner_secret !== null,
    status: record.status,
    statusReason: record.status_reason,
  };
}

/** A copy, so a caller can't change what the store holds. */
const copy = (bytes: Uint8Array | null) => (bytes ? bytes.slice() : null);

export class IdbSecretStore implements SecretStore {
  constructor(
    private readonly db: LibraryDb,
    private readonly now: () => number = Date.now,
  ) {}

  /** Secrets on the web are stored as they are (§8.2). */
  async protection(): Promise<SecretProtection> {
    return "plain_text";
  }

  private read(docId: string): Promise<RemoteRecord | null> {
    return this.db.run<RemoteRecord | null>(
      [STORES.remotes],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const request = tx.objectStore(STORES.remotes).get(docId);
        request.onsuccess = guard(() =>
          done((request.result as RemoteRecord | undefined) ?? null),
        );
      },
    );
  }

  /** The document's share, without its secrets, or null (a Local document). */
  async getRemote(docId: string): Promise<RemoteRow | null> {
    const record = await this.read(docId);
    return record ? toRow(record) : null;
  }

  /** The secrets, for the share client only. */
  async remoteSecrets(docId: string): Promise<StoredSecrets | null> {
    const record = await this.read(docId);
    if (!record) return null;
    return {
      edit: copy(record.edit_secret),
      view: copy(record.view_secret),
      owner: copy(record.owner_secret),
    };
  }

  /**
   * Records a pending share, a commit or a join, replacing an earlier row
   * of the document (Reset link mints a new share id). Refused for a
   * trashed or missing document, a template, or a share id another
   * document already holds: one share, one document.
   */
  putRemote(input: PutRemote): Promise<void> {
    try {
      checkInput(input);
    } catch (error) {
      return Promise.reject(error);
    }
    const now = this.now();
    return this.db.run<void>(
      [STORES.docs, STORES.remotes],
      "readwrite",
      "strict",
      (tx, { fail, guard }) => {
        const docs = tx.objectStore(STORES.docs);
        const remotes = tx.objectStore(STORES.remotes);
        const doc = docs.get(input.docId);
        doc.onsuccess = guard(() => {
          const row = doc.result as DocRow | undefined;
          if (!row || row.trashed_at !== null)
            return fail(new DocStoreError("not_found", "no such document"));
          if (row.kind !== "doc")
            return fail(invalid("a template is never shared"));
          const others = remotes.index("by_share").getAll(input.shareId);
          others.onsuccess = guard(() => {
            const taken = (others.result as RemoteRecord[]).some(
              (other) =>
                other.server === input.server && other.doc_id !== input.docId,
            );
            if (taken)
              return fail(invalid("share already belongs to a document"));
            const existing = remotes.get(input.docId);
            existing.onsuccess = guard(() => {
              const before = existing.result as RemoteRecord | undefined;
              const record: RemoteRecord = {
                doc_id: input.docId,
                server: input.server,
                share_id: input.shareId,
                role: input.role,
                status: input.status,
                status_reason: input.statusReason,
                edit_secret: copy(input.secrets.edit),
                view_secret: copy(input.secrets.view),
                owner_secret: copy(input.secrets.owner),
                created_at: before?.created_at ?? now,
                modified_at: now,
              };
              remotes.put(record);
            });
          });
        });
      },
    );
  }

  /** A new persisted sync state; `not_found` when the row (of `shareId`) is gone. */
  setRemoteStatus(input: {
    docId: string;
    status: RemoteStatus;
    statusReason: string | null;
    shareId?: string;
  }): Promise<void> {
    try {
      checkStatus(input.status, input.statusReason);
    } catch (error) {
      return Promise.reject(error);
    }
    const now = this.now();
    return this.db.run<void>(
      [STORES.remotes],
      "readwrite",
      "strict",
      (tx, { fail, guard }) => {
        const remotes = tx.objectStore(STORES.remotes);
        const request = remotes.get(input.docId);
        request.onsuccess = guard(() => {
          const record = request.result as RemoteRecord | undefined;
          if (
            !record ||
            (input.shareId !== undefined && record.share_id !== input.shareId)
          )
            return fail(new DocStoreError("not_found", "no such remote"));
          remotes.put({
            ...record,
            status: input.status,
            status_reason: input.statusReason,
            modified_at: now,
          });
        });
      },
    );
  }

  /** Deletes the row and its secrets (only `shareId`'s, when given). */
  deleteRemote(input: { docId: string; shareId?: string }): Promise<void> {
    return this.db.run<void>(
      [STORES.remotes],
      "readwrite",
      "strict",
      (tx, { guard }) => {
        const remotes = tx.objectStore(STORES.remotes);
        const request = remotes.get(input.docId);
        request.onsuccess = guard(() => {
          const record = request.result as RemoteRecord | undefined;
          if (!record) return;
          if (input.shareId !== undefined && record.share_id !== input.shareId)
            return;
          remotes.delete(input.docId);
        });
      },
    );
  }

  listRemotes(): Promise<RemoteRow[]> {
    return this.db.run<RemoteRow[]>(
      [STORES.remotes],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const request = tx.objectStore(STORES.remotes).getAll();
        request.onsuccess = guard(() =>
          done((request.result as RemoteRecord[]).map(toRow)),
        );
      },
    );
  }

  /** The document holding `shareId` on `server`, and whether it is in Trash. */
  findRemote(input: {
    server: string;
    shareId: string;
  }): Promise<{ docId: string; trashed: boolean } | null> {
    return this.db.run<{ docId: string; trashed: boolean } | null>(
      [STORES.docs, STORES.remotes],
      "readonly",
      null,
      (tx, { done, guard }) => {
        done(null);
        const request = tx
          .objectStore(STORES.remotes)
          .index("by_share")
          .getAll(input.shareId);
        request.onsuccess = guard(() => {
          const record = (request.result as RemoteRecord[]).find(
            (row) => row.server === input.server,
          );
          if (!record) return;
          const doc = tx.objectStore(STORES.docs).get(record.doc_id);
          doc.onsuccess = guard(() => {
            const row = doc.result as DocRow | undefined;
            if (row) done({ docId: row.id, trashed: row.trashed_at !== null });
          });
        });
      },
    );
  }

  /** The share's stop-sharing key state (Q2), or null. */
  async stopKeyState(docId: string): Promise<StopKeyState | null> {
    return (await this.read(docId))?.stop_key ?? null;
  }

  /** Records the key state on `shareId`'s row only (a reset since wins). */
  setStopKeyState(
    docId: string,
    shareId: string,
    state: StopKeyState | null,
  ): Promise<void> {
    return this.db.run<void>(
      [STORES.remotes],
      "readwrite",
      "strict",
      (tx, { guard }) => {
        const remotes = tx.objectStore(STORES.remotes);
        const request = remotes.get(docId);
        request.onsuccess = guard(() => {
          const record = request.result as RemoteRecord | undefined;
          if (!record || record.share_id !== shareId) return;
          const { stop_key: _old, ...rest } = record;
          remotes.put(state ? { ...rest, stop_key: state } : rest);
        });
      },
    );
  }

  // ---- SecretStore -----------------------------------------------------

  async get(docId: string, kind: SecretKind): Promise<Uint8Array | null> {
    const record = await this.read(docId);
    return record ? copy(record[COLUMN[kind]]) : null;
  }

  /** Replaces one secret of an existing row (`not_found` without one). */
  put(docId: string, kind: SecretKind, secret: Uint8Array): Promise<void> {
    try {
      checkSecret(kind, secret);
    } catch (error) {
      return Promise.reject(error);
    }
    const now = this.now();
    return this.db.run<void>(
      [STORES.remotes],
      "readwrite",
      "strict",
      (tx, { fail, guard }) => {
        const remotes = tx.objectStore(STORES.remotes);
        const request = remotes.get(docId);
        request.onsuccess = guard(() => {
          const record = request.result as RemoteRecord | undefined;
          if (!record)
            return fail(new DocStoreError("not_found", "no such remote"));
          remotes.put({
            ...record,
            [COLUMN[kind]]: copy(secret),
            modified_at: now,
          });
        });
      },
    );
  }

  /** Forgets every secret of the document, with its row (Stop sharing, Keep as Local). */
  forget(docId: string): Promise<void> {
    return this.deleteRemote({ docId });
  }
}

/**
 * The share client's view of the web library: `remotes` through
 * `secrets`, and documents through the caller's index (so the open list
 * learns of a joined document at once).
 */
export function idbShareLibrary(
  secrets: IdbSecretStore,
  db: LibraryDb,
  docs: {
    createDoc(): Promise<string>;
    discardDoc(id: string): Promise<void>;
  },
): ShareLibrary {
  return {
    getRemote: (docId) => secrets.getRemote(docId),
    remoteSecrets: (docId) => secrets.remoteSecrets(docId),
    putRemote: (input) => secrets.putRemote(input),
    setRemoteStatus: (input) => secrets.setRemoteStatus(input),
    deleteRemote: (input) => secrets.deleteRemote(input),
    listRemotes: () => secrets.listRemotes(),
    findRemote: (input) => secrets.findRemote(input),
    lineage: (docId) =>
      db.run<string>(
        [STORES.docs],
        "readonly",
        null,
        (tx, { done, fail, guard }) => {
          const request = tx.objectStore(STORES.docs).get(docId);
          request.onsuccess = guard(() => {
            const row = request.result as DocRow | undefined;
            if (!row)
              return fail(new DocStoreError("not_found", "no such document"));
            done(row.lineage);
          });
        },
      ),
    createDoc: () => docs.createDoc(),
    discardDoc: (id) => docs.discardDoc(id),
  };
}
