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
import { documentTitle } from "@/lib/headless/document-text";
import {
  SchemaMismatchError,
  yDocToProseMirror,
} from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import { decodeTinydoc } from "@/lib/tinydoc/format";

import type {
  BackupWorkerReply,
  BackupWorkerRequest,
  InspectRequest,
  RenderRequest,
} from "./protocol";

/** A backup file: decoded, applied to a throwaway doc, titled. */
function inspect(request: InspectRequest): BackupWorkerReply {
  const decoded = decodeTinydoc(request.bytes);
  if (!decoded.ok) return { id: request.id, ok: false, code: decoded.error };
  const { header, state } = decoded.file;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const title = documentTitle(yDocToProseMirror(doc)).trim();
    return {
      id: request.id,
      ok: true,
      inspected: {
        state,
        lineage: header.lineage,
        schema: header.schema,
        savedAt: header.savedAt,
        title,
        hexes: collectAssetRefs(doc),
      },
    };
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

function render(request: RenderRequest): BackupWorkerReply {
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
  parentPort?.postMessage(
    request.op === "inspect" ? inspect(request) : render(request),
  );
});
