/**
 * The desktop `BlobStore` on the engine, in-process (P2.6b): the renderer's
 * `createRpcBlobStore` whose calls go straight to a `Library` on
 * `bun:sqlite`, the way `asset.*` reaches the worker through main. Documents
 * a case names are created and held by one window on first use, as main's
 * registry requires.
 */
import type { SqliteDriver } from "@/desktop/storage/engine/driver";
import type { Library } from "@/desktop/storage/engine/library";
import {
  createRpcBlobStore,
  type RpcBlobStore,
} from "@/lib/platform/desktop/rpc-blob-store";

export const TEST_OWNER = "w1";

/** The engine's connection, for raw assertions. */
export function connOf(library: Library): SqliteDriver {
  const db = (library as unknown as { db: SqliteDriver | null }).db;
  if (!db) throw new Error("library is closed");
  return db;
}

/** Creates (if needed) and holds `docId` for {@link TEST_OWNER}. */
export function holdDoc(library: Library, docId: string): void {
  if (!library.exists(docId)) library.createDoc({ id: docId });
  library.claim(docId, TEST_OWNER);
}

export function engineBlobStore(
  library: Library,
  options: { graceMs?: number } = {},
): RpcBlobStore {
  return createRpcBlobStore({
    call: async (op, args) => {
      switch (op) {
        case "put": {
          const put = args as Parameters<typeof library.putAsset>[1];
          holdDoc(library, put.docId);
          return library.putAsset(TEST_OWNER, put) as never;
        }
        case "has":
          return library.hasAssets(
            (args as { hexes: string[] }).hexes,
          ) as never;
        case "recount": {
          const { docId, hexes } = args as { docId: string; hexes: string[] };
          holdDoc(library, docId);
          library.recountAssets(docId, TEST_OWNER, hexes);
          return null as never;
        }
      }
      throw new Error(`unknown op ${op}`);
    },
    urlOf: (hex) => `app://tinydocy/_asset/${hex}`,
    read: async (hex) => {
      const found = library.readAsset(hex);
      return found
        ? new Blob([found.bytes as Uint8Array<ArrayBuffer>], {
            type: found.mime,
          })
        : null;
    },
    gc: async (now) => {
      const { deleted, bytes } = library.gcAssets(now, options.graceMs);
      return { deleted, bytes };
    },
  });
}

/** A `version` row, as a Live version save (P4.8) will add. */
export function addVersionRow(library: Library, docId: string, hex: string) {
  connOf(library)
    .prepare(
      `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
       VALUES (?, ?, 'version', NULL)
       ON CONFLICT (doc_id, hash, kind) DO UPDATE SET dropped_at = NULL`,
    )
    .run(docId, hex);
}
