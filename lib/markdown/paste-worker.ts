/**
 * The Markdown paste worker (P2.12): the paste decision and parse off the
 * main thread, on the headless schema (`lib/headless`, the editor's schema
 * without a view). The reply is the slice as JSON, `null` for plain text,
 * or `main` when the text has inline HTML: a worker has no `DOMParser`, so
 * only the main thread parses `<u>` or `<sup>` the way the editor does.
 */
import { decidePaste } from "@/lib/markdown/paste-decision";
import type {
  PasteWorkerReply,
  PasteWorkerRequest,
} from "@/lib/markdown/paste-worker-client";

const scope = globalThis as unknown as {
  postMessage(message: PasteWorkerReply): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<PasteWorkerRequest>) => void,
  ): void;
};

scope.addEventListener("message", ({ data }) => {
  let result: PasteWorkerReply["result"];
  try {
    result = decidePaste(data.text);
  } catch {
    result = null;
  }
  scope.postMessage({ id: data.id, result });
});
