/**
 * Messages between main and the backup thread (`backup-worker.ts`): the
 * thread turns a document's state into Markdown with the headless
 * serializer (`lib/headless`), so main never decodes Yjs and its event
 * loop stays free while a large document is serialized. No runtime
 * imports, so main's bundle doesn't take the serializer.
 */

export type RenderRequest = {
  id: number;
  op: "render";
  state: Uint8Array;
  tags: readonly string[];
  createdAt: number;
  modifiedAt: number;
};

/**
 * Restore from backup… (P2.9b follow-up): a `.tinydoc` file's bytes, read
 * by main and converted here exactly as an import is (`convertImportFile`:
 * the import guard, migrations, address filtering, heading ids, a fresh
 * document), keeping only `asset:sha256-…` image refs besides, so main
 * never parses a file it didn't write.
 */
export type InspectRequest = {
  id: number;
  op: "inspect";
  /** The file's base name (its kind, and the title of last resort). */
  name: string;
  bytes: Uint8Array;
};

export type BackupWorkerRequest = RenderRequest | InspectRequest;

/** What a backup file holds, as far as a restore needs it. */
export type InspectedBackup = {
  /** One update of a fresh document (no history), at `DOC_SCHEMA`. */
  state: Uint8Array;
  lineage: string | null;
  schema: number;
  savedAt: number | null;
  /** The document's own title (its first block), "" when it has none. */
  title: string;
  /** Images it references (`asset:sha256-<hex>`), each once. */
  hexes: string[];
};

export type BackupWorkerFailure =
  /** Not a TinyDocy file, or a damaged one. */
  | "corrupt"
  /** Made with a newer TinyDocy (format or schema). */
  | "too_new"
  | "too_large"
  /** Content the headless schema doesn't know. */
  | "schema";

/**
 * A rendered document: its Markdown (null when the headless schema can't
 * read it), and the images it references either way, so a backup copies
 * them even when the Markdown fails.
 */
export type RenderedMarkdown = { markdown: string | null; hexes: string[] };

export type BackupWorkerReply =
  | { id: number; ok: true; rendered: RenderedMarkdown }
  | { id: number; ok: true; inspected: InspectedBackup }
  | { id: number; ok: false; code: BackupWorkerFailure };
