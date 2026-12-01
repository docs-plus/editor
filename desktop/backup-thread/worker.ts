/**
 * The backup thread (bundled as `backup-worker.cjs`): Markdown for the
 * mirror and Export all…, one document at a time, with the headless
 * serializer. A `worker_thread`, so main can stop it at once
 * (`terminate()`: pure JavaScript, no native call to wait for) when a
 * document takes too long, an export is cancelled or the app quits.
 */
import { parentPort } from "node:worker_threads";

import * as Y from "yjs";

import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { exportMarkdown } from "@/lib/headless/markdown-export";

import type { BackupWorkerReply, BackupWorkerRequest } from "./protocol";

function render(request: BackupWorkerRequest): BackupWorkerReply {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, request.state);
  } catch {
    doc.destroy();
    return { id: request.id, ok: false, code: "corrupt" };
  }
  try {
    const hexes = collectAssetRefs(doc);
    let markdown: string | null = null;
    try {
      markdown = exportMarkdown(doc, {
        tags: request.tags,
        createdAt: request.createdAt,
        modifiedAt: request.modifiedAt,
      });
    } catch {
      // SchemaMismatchError (or a serializer bug): the `.tinydoc` and the
      // images are still backed up.
      markdown = null;
    }
    return { id: request.id, ok: true, rendered: { markdown, hexes } };
  } finally {
    doc.destroy();
  }
}

parentPort?.on("message", (request: BackupWorkerRequest) => {
  parentPort?.postMessage(render(request));
});
