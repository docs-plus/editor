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
import { DOC_MIGRATIONS } from "@/lib/doc-migrations";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import { convertImportFile } from "@/lib/import/single-file";

import { MAX_ASSET_HASHES } from "../shared/limits";
import type {
  BackupWorkerReply,
  BackupWorkerRequest,
  InspectRequest,
  RenderRequest,
} from "./protocol";

/**
 * A backup file, converted as an import is (`convertImportFile`, with
 * `asset:` image refs kept), plus the images it references, at most
 * {@link MAX_ASSET_HASHES}: more is a damaged or hostile file.
 */
function inspect(request: InspectRequest): BackupWorkerReply {
  const converted = convertImportFile(
    request.name,
    request.bytes,
    DOC_MIGRATIONS,
    { allowAssetRefs: true },
  );
  if (!converted.ok)
    return {
      id: request.id,
      ok: false,
      code:
        converted.failure === "too_new" || converted.failure === "too_large"
          ? converted.failure
          : "corrupt",
    };
  const { file } = converted;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, file.state);
    const hexes = collectAssetRefs(doc);
    if (hexes.length > MAX_ASSET_HASHES)
      return { id: request.id, ok: false, code: "too_large" };
    return {
      id: request.id,
      ok: true,
      inspected: {
        state: file.state,
        lineage: file.lineage,
        schema: file.schema,
        savedAt: file.savedAt,
        title: file.title,
        hexes,
      },
    };
  } catch {
    return { id: request.id, ok: false, code: "corrupt" };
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
  const reply = request.op === "inspect" ? inspect(request) : render(request);
  // A restore's fresh state goes back without a copy.
  parentPort?.postMessage(
    reply,
    reply.ok && "inspected" in reply
      ? [reply.inspected.state.buffer as ArrayBuffer]
      : [],
  );
});
