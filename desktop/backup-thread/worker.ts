/**
 * The backup thread (bundled as `backup-worker.cjs`): Markdown for the
 * mirror and Export all…, one document at a time, with the headless
 * serializer. A `worker_thread`, so main can stop it at once
 * (`terminate()`: pure JavaScript, no native call to wait for) when a
 * document takes too long, an export is cancelled or the app quits.
 */
import { parentPort } from "node:worker_threads";

import * as Y from "yjs";

import { SchemaMismatchError } from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";

import type { BackupWorkerReply, BackupWorkerRequest } from "./protocol";

function render(request: BackupWorkerRequest): BackupWorkerReply {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, request.state);
    const markdown = exportMarkdown(doc, {
      tags: request.tags,
      createdAt: request.createdAt,
      modifiedAt: request.modifiedAt,
    });
    return { id: request.id, ok: true, markdown };
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      code: error instanceof SchemaMismatchError ? "schema" : "corrupt",
    };
  } finally {
    doc.destroy();
  }
}

parentPort?.on("message", (request: BackupWorkerRequest) => {
  parentPort?.postMessage(render(request));
});
