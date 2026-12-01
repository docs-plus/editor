/**
 * Dev-only Playwright hooks for comments (P4.10's e2e and the typing case
 * of comments design §8). Comments are dark, so the web sandbox mounts
 * none; a test that sets `window.__COMMENTS_TEST` before boot gets them
 * mounted on the sandbox's editor (`document-editor.tsx`), and
 * `window.__comments` to load the controller and seed threads. Production
 * builds never reach this module: its only import is a dynamic one behind
 * a `NODE_ENV` check.
 */
import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";

import { COMMENTS_DEPS } from "@/extensions/comments/comments-deps";
import type { MountedComments } from "@/extensions/comments/comments-loader";
import { type CommentRange, createAnchorPair } from "@/lib/comments/anchors";
import { COMMENTS_ROOT } from "@/lib/comments/model";
import { quoteOf } from "@/lib/comments/selection";
import { createCommentStore } from "@/lib/comments/store";

/** Five characters at the start of each paragraph, until `count`. */
function threadRanges(editor: Editor, count: number): CommentRange[] {
  const ranges: CommentRange[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (ranges.length >= count) return false;
    if (node.type.name === "paragraph" && node.textContent.length >= 5) {
      ranges.push({ from: pos + 1, to: pos + 6 });
    }
    return !node.isTextblock;
  });
  return ranges;
}

/** Writes up to `count` threads without the honest-client rates. */
function seedThreads(editor: Editor, doc: Y.Doc, count: number): number {
  const binding = COMMENTS_DEPS.syncBinding(editor.state);
  if (!binding) return 0;
  const store = createCommentStore({
    doc,
    canComment: () => true,
    author: () => ({ id: "P".repeat(22), n: "Perf", k: "#64B5F6" }),
    rates: {
      threads: Number.POSITIVE_INFINITY,
      messages: Number.POSITIVE_INFINITY,
    },
  });
  let made = 0;
  for (const range of threadRanges(editor, count)) {
    const anchors = createAnchorPair(COMMENTS_DEPS, binding, range);
    if (!anchors) continue;
    const quote = quoteOf(editor.state.doc, range);
    if (store.create({ anchors, quote, body: "Perf thread" }).ok) made++;
  }
  return made;
}

/** Installs `window.__comments` for `mounted`; returns the uninstall. */
export function installCommentsTestHooks(
  editor: Editor,
  doc: Y.Doc,
  mounted: MountedComments,
): () => void {
  let localWrites = 0;
  const comments = doc.getMap(COMMENTS_ROOT);
  const countLocal = (_event: unknown, transaction: Y.Transaction) => {
    if (transaction.local) localWrites++;
  };
  comments.observe(countLocal);
  // Kept once `ready()` resolves, so `redraw()` is synchronous.
  let attached: Awaited<ReturnType<MountedComments["controller"]>> = null;
  window.__comments = {
    ready: async () => {
      attached = await mounted.controller();
      return attached !== null;
    },
    seed: (count) => seedThreads(editor, doc, count),
    localCommentWrites: () => localWrites,
    redraw: () => {
      // Two window changes: two highlight redraws, in this task.
      attached?.setWindow(new Set());
      attached?.setWindow(null);
    },
  };
  return () => {
    comments.unobserve(countLocal);
    delete window.__comments;
  };
}
