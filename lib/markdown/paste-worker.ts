/**
 * The Markdown paste worker (P2.12): the paste decision and parse off the
 * main thread, on the headless schema (`lib/headless`, the editor's schema
 * without a view). The reply is the slice as JSON, `null` for plain text,
 * or `main` when the text has inline HTML: a worker has no `DOMParser`, so
 * only the main thread parses `<u>` or `<sup>` the way the editor does.
 */
import { Fragment, Slice } from "@tiptap/pm/model";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { getMarkdownManager } from "@/lib/headless/markdown";
import { markdownPasteSlice } from "@/lib/markdown/parse";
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

type Token = { type: string; tokens?: Token[]; items?: Token[] };

function hasHtml(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) =>
      token.type === "html" ||
      hasHtml(token.tokens ?? []) ||
      hasHtml(token.items ?? []),
  );
}

function decide(text: string): PasteWorkerReply["result"] {
  const manager = getMarkdownManager();
  const slice = markdownPasteSlice(manager, getHeadlessSchema(), text, {
    Fragment,
    Slice,
  });
  if (!slice) return null;
  // The guard above has bounded the parse, so this full lex is cheap.
  if (hasHtml(manager.instance.lexer(text) as Token[])) return "main";
  return slice.toJSON();
}

scope.addEventListener("message", ({ data }) => {
  let result: PasteWorkerReply["result"];
  try {
    result = decide(data.text);
  } catch {
    result = null;
  }
  scope.postMessage({ id: data.id, result });
});
