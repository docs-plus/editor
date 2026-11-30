/**
 * The import worker (P2.8b; onboarding design §4.6): converts one file at
 * a time with `convertImportFile`, off the renderer thread, so a file that
 * makes the Markdown tokenizers crawl can be killed (`convert-client.ts`
 * terminates it after `CONVERT_TIMEOUT_MS`). A worker has no `DOMParser`,
 * so raw HTML in Markdown stays literal text (the split the onboarding
 * design plans: IM1 hands such tokens to the renderer's sanitiser).
 */
import type {
  ConvertWorkerReply,
  ConvertWorkerRequest,
} from "@/lib/import/convert-client";
import { convertImportFile } from "@/lib/import/single-file";

const scope = globalThis as unknown as {
  postMessage(message: ConvertWorkerReply, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<ConvertWorkerRequest>) => void,
  ): void;
};

scope.addEventListener("message", ({ data }) => {
  let result: ConvertWorkerReply["result"];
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
