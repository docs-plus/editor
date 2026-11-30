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

export type BackupWorkerReply =
  | { id: number; ok: true; markdown: string }
  | { id: number; ok: false; code: "schema" | "corrupt" };
