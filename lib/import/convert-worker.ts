/**
 * The import worker (P2.8b; onboarding design §4.6): converts one file at
 * a time with `convertImportFile`, off the renderer thread, so a file that
 * makes the Markdown tokenizers crawl can be killed (`convert-client.ts`
 * terminates it after `CONVERT_TIMEOUT_MS`). A worker has no `DOMParser`:
 * single-file conversion keeps raw HTML in Markdown as literal text, and
 * the engine's drafts (`mode: "draft"`, IM1) hand it to the renderer's
 * sanitiser (`html-handoff.ts`).
 */
import type {
  ConvertWorkerReply,
  ConvertWorkerRequest,
} from "@/lib/import/convert-client";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { convertImportFile } from "@/lib/import/single-file";

const scope = globalThis as unknown as {
  postMessage(message: ConvertWorkerReply, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<ConvertWorkerRequest>) => unknown,
  ): void;
};

scope.addEventListener("message", async ({ data }) => {
  if (data.mode === "encode") {
    let encoded: Extract<ConvertWorkerReply, { encoded: unknown }>["encoded"];
    try {
      encoded = encodeDraftJson(data.json, data.title);
    } catch {
      encoded = { ok: false, failure: "corrupt" };
    }
    scope.postMessage(
      { id: data.id, encoded },
      encoded.ok ? [encoded.doc.state.buffer as ArrayBuffer] : [],
    );
    return;
  }
  if (data.mode === "draft") {
    let draft: Extract<ConvertWorkerReply, { draft: unknown }>["draft"];
    try {
      draft = await convertDocumentAsync(data.name, data.bytes);
    } catch {
      draft = { ok: false, failure: "corrupt" };
    }
    // A Word file's images move to the window (transferred, not copied).
    scope.postMessage(
      { id: data.id, draft },
      draft.ok
        ? (draft.draft.images ?? []).map((image) => image.buffer as ArrayBuffer)
        : [],
    );
    return;
  }
  let result: Extract<ConvertWorkerReply, { result: unknown }>["result"];
  try {
    result = convertImportFile(data.name, data.bytes);
  } catch {
    result = { ok: false, failure: "corrupt" };
  }
  scope.postMessage(
    { id: data.id, result },
    result.ok ? [result.file.state.buffer as ArrayBuffer] : [],
  );
});
