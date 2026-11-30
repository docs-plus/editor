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

export type BackupWorkerRequest = RenderRequest;

/**
 * A rendered document: its Markdown (null when the headless schema can't
 * read it), and the images it references either way, so a backup copies
 * them even when the Markdown fails.
 */
export type RenderedMarkdown = { markdown: string | null; hexes: string[] };

export type BackupWorkerReply =
  | { id: number; ok: true; rendered: RenderedMarkdown }
  | { id: number; ok: false; code: "corrupt" };
