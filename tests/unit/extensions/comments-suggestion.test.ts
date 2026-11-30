/**
 * Suggested replacements (comments design §9.2, P4.12) on a live
 * collaborative editor: offering one, Apply as one transaction inside the
 * editor's undo that re-anchors the thread to the new text and resolves it
 * as applied, ⌘Z reverting only the text, the pill's Undo doing both while
 * the Apply is the top step, the stale guard and the formatting warning.
 */
import { afterEach, describe, expect, it } from "bun:test";

import {
  attachComments,
  type CommentsController,
} from "@/extensions/comments/comments-controller";
import { COMMENTS_DEPS } from "@/extensions/comments/comments-deps";
import { DecorationHost } from "@/extensions/decoration-host/decoration-host";
import type { Status, ThreadHead } from "@/lib/comments/model";
import { suggestableText, suggestionOf } from "@/lib/comments/suggestion";

import {
  type CollabEditorFixture,
  createCollabEditor,
} from "../../helpers/collab-editor";

// Title / "hello world": the paragraph's text starts at 8; "world" is 14..19.
const WORLD = { from: 14, to: 19 };
const IDENTITY = {
  id: "A".repeat(22),
  name: "Calm Otter",
  color: "#64B5F6" as const,
};

let fixture: CollabEditorFixture | null = null;
let controller: CommentsController | null = null;

afterEach(() => {
  controller?.destroy();
  controller = null;
  fixture?.destroy();
  fixture = null;
});

function setup(canComment = true) {
  fixture = createCollabEditor({
    extensions: [
      DecorationHost.configure({ layers: [{ name: "comments", map: true }] }),
    ],
  });
  const { editor, client } = fixture;
  controller = attachComments({
    editor,
    doc: client,
    deps: COMMENTS_DEPS,
    canComment: () => canComment,
    identity: () => IDENTITY,
    schedule: () => () => {},
    idle: (run) => {
      run();
      return () => {};
    },
  });
  return { f: fixture, ctl: controller };
}

const text = (f: CollabEditorFixture) => f.editor.state.doc.textContent;

function suggest(ctl: CommentsController, suggestion = "there") {
  const result = ctl.createFromSelection("Better word", WORLD, suggestion);
  if (!result.ok) throw new Error(result.reason);
  return result.tid;
}

const status = (f: CollabEditorFixture, tid: string) =>
  f.client.getMap("comments").get(`s:${tid}`) as Status | undefined;

/** Lets the microtask re-anchor run, then the frame. */
async function settle(ctl: CommentsController) {
  await Promise.resolve();
  ctl.flush();
}

describe("suggested replacement", () => {
  it("offers one only inside one paragraph and within the quote's length", () => {
    const { f, ctl } = setup();
    expect(ctl.suggestable(WORLD)).toEqual({ ok: true, text: "world" });
    // From the title into the paragraph: two blocks.
    expect(ctl.suggestable({ from: 3, to: 12 })).toEqual({
      ok: false,
      reason: "spans",
    });
    f.editor.commands.insertContentAt(19, " ".concat("x".repeat(300)));
    expect(suggestableText(f.editor.state.doc, { from: 8, to: 320 })).toEqual({
      ok: false,
      reason: "long",
    });
  });

  it("stores the suggestion as one clean line with the quote", () => {
    const { ctl } = setup();
    const tid = suggest(ctl, "  there ‮  friend ");
    const thread = ctl.getSnapshot().threads.find((t) => t.tid === tid);
    expect(thread?.head.q).toBe("world");
    expect(thread?.head.sg).toBe("there friend");
    expect(ctl.createFromSelection("x", WORLD, "   ").ok).toBe(false);
  });

  it("Apply replaces the text in one undo step, re-anchors and resolves as applied", async () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    expect(ctl.suggestion(tid)).toEqual({
      fresh: true,
      formatted: false,
      editable: true,
    });
    const applied = ctl.applySuggestion(tid);
    expect(applied.ok).toBe(true);
    expect(text(f)).toContain("hello there");
    await settle(ctl);
    const range = ctl.getSnapshot().ranges.get(tid);
    expect(range && f.editor.state.doc.textBetween(range.from, range.to)).toBe(
      "there",
    );
    expect(status(f, tid)).toMatchObject({ r: true, ap: true });
    // ⌘Z reverts only the text; the thread stays resolved.
    f.editor.commands.undo();
    expect(text(f)).toContain("hello world");
    expect(status(f, tid)?.r).toBe(true);
  });

  it("the pill's Undo reverts the text and reopens, while the Apply is the top step", async () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    const applied = ctl.applySuggestion(tid);
    if (!applied.ok) throw new Error(applied.reason);
    applied.undo();
    expect(text(f)).toContain("hello world");
    expect(status(f, tid)?.r).toBe(false);
    // The thread is back on the old text (its earlier anchor pair).
    await settle(ctl);
    const range = ctl.getSnapshot().ranges.get(tid);
    expect(range && f.editor.state.doc.textBetween(range.from, range.to)).toBe(
      "world",
    );

    // After another edit, the pill's Undo only reopens.
    const again = ctl.applySuggestion(tid);
    if (!again.ok) throw new Error(again.reason);
    f.editor.commands.insertContentAt(8, "Oh, ");
    again.undo();
    expect(text(f)).toContain("Oh, hello there");
    expect(status(f, tid)?.r).toBe(false);
  });

  it("stale: once the text changed, Apply is refused and nothing changes", async () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    f.editor.commands.insertContentAt(16, "r");
    await settle(ctl);
    expect(ctl.suggestion(tid).fresh).toBe(false);
    const before = text(f);
    expect(ctl.applySuggestion(tid)).toEqual({ ok: false, reason: "stale" });
    expect(text(f)).toBe(before);
    expect(status(f, tid)).toBeUndefined();
  });

  it("warns over formatting, and the plain text replaces it", () => {
    const { f, ctl } = setup();
    f.editor.chain().setTextSelection(WORLD).toggleBold().run();
    const tid = suggest(ctl);
    expect(ctl.suggestion(tid)).toEqual({
      fresh: true,
      formatted: true,
      editable: true,
    });
    expect(ctl.applySuggestion(tid).ok).toBe(true);
    let bold = false;
    f.editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.length) bold = true;
    });
    expect(bold).toBe(false);
  });

  it("isn't applied where comments or edits aren't allowed", () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    f.editor.setEditable(false);
    expect(ctl.suggestion(tid).editable).toBe(false);
    expect(ctl.applySuggestion(tid)).toEqual({
      ok: false,
      reason: "not-allowed",
    });
    expect(text(f)).toContain("hello world");
  });

  it("a hard break in the range reads as a space and counts as formatting", () => {
    const { f, ctl } = setup();
    // "hello wo<br>rld": the break sits inside the commented range.
    f.editor.chain().setTextSelection(16).setHardBreak().run();
    const range = { from: 14, to: 20 };
    expect(ctl.suggestable(range)).toEqual({ ok: true, text: "wo rld" });
    const result = ctl.createFromSelection("Join it", range, "world");
    if (!result.ok) throw new Error(result.reason);
    const thread = ctl.getSnapshot().threads.find((t) => t.tid === result.tid);
    expect(thread?.head.q).toBe("wo rld");
    // Apply would drop the break: the card warns first.
    expect(ctl.suggestion(result.tid)).toMatchObject({
      fresh: true,
      formatted: true,
    });
  });

  it("a head whose sg the entry check would refuse is no suggestion", () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    const map = f.client.getMap("comments");
    for (const sg of ["two\nlines", "", "x".repeat(2_001), 42, "  padded  "]) {
      map.set(`t:${tid}`, { ...(map.get(`t:${tid}`) as object), sg });
      expect(ctl.suggestion(tid).fresh).toBe(false);
      expect(ctl.applySuggestion(tid)).toEqual({
        ok: false,
        reason: "missing",
      });
    }
    expect(text(f)).toContain("hello world");
    expect(
      suggestionOf({ ...(map.get(`t:${tid}`) as ThreadHead), sg: "ok" }),
    ).toBe("ok");
  });

  it("refuses Apply on a thread already resolved", () => {
    const { f, ctl } = setup();
    const tid = suggest(ctl);
    ctl.store.setResolved(tid, true);
    expect(ctl.applySuggestion(tid)).toEqual({ ok: false, reason: "resolved" });
    expect(text(f)).toContain("hello world");
  });
});
