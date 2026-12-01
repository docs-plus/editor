/**
 * The comments controller on a live collaborative editor (comments design
 * §5.3, §8, §9.1): highlights through the decoration host, re-anchoring
 * through the real sync plugin, remote re-resolution, undo isolation,
 * view-only silence and cleanup.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import type * as Y from "yjs";

import {
  attachComments,
  authorOf,
  type CommentsController,
  DETACHED_AFTER_MS,
  IDLE_TIMEOUT_MS,
  OPEN_SLICE,
} from "@/extensions/comments/comments-controller";
import { COMMENTS_DEPS } from "@/extensions/comments/comments-deps";
import { DecorationHost } from "@/extensions/decoration-host/decoration-host";
import { createAnchorPair, resolveAnchors } from "@/lib/comments/anchors";
import { type Anchors, anchorKey, COMMENT_ORIGIN } from "@/lib/comments/model";
import { createCommentStore } from "@/lib/comments/store";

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

function setup(canComment = true, server?: Y.Doc, skipTypingChecks = true) {
  fixture = createCollabEditor({
    server,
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
    skipTypingChecks,
    // Frames run when the test flushes; idle slices run at once.
    schedule: () => () => {},
    idle: (run) => {
      run();
      return () => {};
    },
  });
  return { fixture, controller, editor };
}

const highlighted = (fixtureOf: CollabEditorFixture) =>
  [...fixtureOf.editor.view.dom.querySelectorAll(".comment-range")].map(
    (node) => node.textContent,
  );

function rangeText(
  ctl: CommentsController,
  tid: string,
  f: CollabEditorFixture,
) {
  const range = ctl.getSnapshot().ranges.get(tid);
  return range
    ? f.editor.state.doc.textBetween(range.from, range.to, "|")
    : null;
}

function comment(ctl: CommentsController, f: CollabEditorFixture) {
  f.editor.commands.setTextSelection(WORLD);
  const result = ctl.createFromSelection("Nice word");
  if (!result.ok) throw new Error(result.reason);
  return result.tid;
}

describe("comments controller", () => {
  it("comments on the selection and draws it in the comments layer", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    expect(highlighted(f)).toEqual(["world"]);
    expect(
      f.editor.view.dom.querySelector(`[data-comment-thread="${tid}"]`),
    ).not.toBeNull();
    expect(ctl.getSnapshot().threads.map((thread) => thread.head.q)).toEqual([
      "world",
    ]);
    expect(ctl.getSnapshot().threads[0].head.au).toEqual({
      id: IDENTITY.id,
      n: IDENTITY.name,
      k: IDENTITY.color,
    });
  });

  it("anchors, re-anchors and resolves with no network (offline, §6)", () => {
    const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
    const calls: string[] = [];
    globalThis.fetch = (async () => {
      calls.push("fetch");
      throw new Error("offline");
    }) as unknown as typeof fetch;
    globalThis.WebSocket = class {
      constructor() {
        calls.push("WebSocket");
        throw new Error("offline");
      }
    } as unknown as typeof WebSocket;
    try {
      const { fixture: f, controller: ctl } = setup();
      const tid = comment(ctl, f);
      // A structural edit before the range re-anchors it.
      f.editor.commands.setTextSelection(8);
      f.editor.commands.splitBlock();
      ctl.flush();
      expect(rangeText(ctl, tid, f)).toBe("world");
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = real.fetch;
      globalThis.WebSocket = real.WebSocket;
    }
  });

  it("comments on the word at the caret, and refuses where there is none", () => {
    const { fixture: f, controller: ctl } = setup();
    f.editor.commands.setTextSelection(16);
    const result = ctl.createFromSelection("On a word");
    expect(result.ok).toBe(true);
    expect(highlighted(f)).toEqual(["world"]);
  });

  it("maps the highlight while typing, without re-anchoring", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    const before = f.client.getMap("comments").get(anchorKey(tid));
    // Not even an empty comment transaction per keystroke.
    const commentTransactions: unknown[] = [];
    f.client.on("afterTransaction", (tr) => {
      if (tr.origin === COMMENT_ORIGIN) commentTransactions.push(tr);
    });
    f.editor.commands.insertContentAt(8, "oh ");
    // "oh hello world": typing right after "world" (17..22) stays outside.
    f.editor.commands.insertContentAt(22, "!");
    ctl.flush();
    expect(highlighted(f)).toEqual(["world"]);
    expect(f.client.getMap("comments").get(anchorKey(tid))).toBe(before);
    expect(commentTransactions).toHaveLength(0);
  });

  it("re-anchors after a local block type change, keeping the old pair", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.editor.commands.setTextSelection(10);
    f.editor.commands.setNode("heading", { level: 2 });
    ctl.flush();
    const anchors = f.client.getMap("comments").get(anchorKey(tid)) as Anchors;
    expect(anchors.ps).toBeInstanceOf(Uint8Array);
    expect(rangeText(ctl, tid, f)).toBe("world");
    expect(highlighted(f)).toEqual(["world"]);
  });

  it("re-anchors after Enter before the range in the same paragraph", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.editor.commands.setTextSelection(10);
    f.editor.commands.splitBlock();
    ctl.flush();
    expect(rangeText(ctl, tid, f)).toBe("world");
    expect(highlighted(f)).toEqual(["world"]);
  });

  it("re-resolves after a collaborator's edit and never re-anchors from it", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    const writes: unknown[] = [];
    f.client.on("afterTransaction", (tr) => {
      if (tr.origin === COMMENT_ORIGIN) writes.push(tr.origin);
    });
    f.remote((fragment) => {
      const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(0, "remote ");
    });
    ctl.flush();
    expect(rangeText(ctl, tid, f)).toBe("world");
    expect(writes).toEqual([]);
  });

  it("keeps comments out of the editor's undo stack", () => {
    const { fixture: f, controller: ctl } = setup();
    f.editor.commands.insertContentAt(8, "typed ");
    const tid = comment(ctl, f);
    f.editor.commands.undo();
    ctl.flush();
    expect(f.client.getMap("comments").has(`t:${tid}`)).toBe(true);
    expect(f.editor.state.doc.textContent).not.toContain("typed");
  });

  it("shows a thread as Detached only after its anchor fails for 1.5 s", async () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.editor.commands.deleteRange(WORLD);
    ctl.flush();
    expect(ctl.getSnapshot().ranges.has(tid)).toBe(false);
    expect(ctl.getSnapshot().detached.has(tid)).toBe(false);
    expect(highlighted(f)).toEqual([]);
    await Bun.sleep(DETACHED_AFTER_MS + 100);
    expect(ctl.getSnapshot().detached.has(tid)).toBe(true);
  });

  it("brings a deleted thread back when local undo restores its text", async () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.editor.commands.deleteRange(WORLD);
    ctl.flush();
    expect(ctl.getSnapshot().ranges.has(tid)).toBe(false);
    await Bun.sleep(DETACHED_AFTER_MS + 100);
    expect(ctl.getSnapshot().detached.has(tid)).toBe(true);
    // Undo is a change-origin transaction, and no comment key changes.
    f.editor.commands.undo();
    ctl.flush();
    expect(rangeText(ctl, tid, f)).toBe("world");
    expect(ctl.getSnapshot().detached.has(tid)).toBe(false);
    expect(highlighted(f)).toEqual(["world"]);
  });

  it("brings a thread back for everyone when a collaborator's undo restores its text", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    const other = createCollabEditor({
      server: f.server,
      extensions: [
        DecorationHost.configure({ layers: [{ name: "comments", map: true }] }),
      ],
    });
    const otherCtl = attachComments({
      editor: other.editor,
      doc: other.client,
      deps: COMMENTS_DEPS,
      canComment: () => true,
      identity: () => ({ ...IDENTITY, id: "B".repeat(22) }),
      schedule: () => () => {},
      idle: (run) => {
        run();
        return () => {};
      },
    });
    try {
      other.editor.commands.deleteRange(WORLD);
      otherCtl.flush();
      ctl.flush();
      expect(ctl.getSnapshot().ranges.has(tid)).toBe(false);
      // Yjs follows undo's re-created text (`redone`) only on the client
      // that undid, so that client writes anchors everyone can resolve.
      other.editor.commands.undo();
      otherCtl.flush();
      ctl.flush();
      expect(rangeText(otherCtl, tid, other)).toBe("world");
      expect(rangeText(ctl, tid, f)).toBe("world");
      expect(highlighted(f)).toEqual(["world"]);
    } finally {
      otherCtl.destroy();
      other.destroy();
    }
  });

  it("re-anchors a local split before a collaborator's edit lands in the block", async () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.editor.commands.setTextSelection(10);
    f.editor.commands.splitBlock();
    // A collaborator's update is its own task: it lands after this one.
    await Promise.resolve();
    f.remote((fragment) => {
      const text = (fragment.get(2) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(0, "so ");
    });
    ctl.flush();
    expect(f.editor.state.doc.child(2).textContent).toBe("so llo world");
    expect(rangeText(ctl, tid, f)).toBe("world");
    const anchors = f.client.getMap("comments").get(anchorKey(tid)) as Anchors;
    const binding = COMMENTS_DEPS.syncBinding(f.editor.state);
    if (!binding) throw new Error("no binding");
    const range = resolveAnchors(COMMENTS_DEPS, binding, anchors);
    expect(range && f.editor.state.doc.textBetween(range.from, range.to)).toBe(
      "world",
    );
  });

  it("re-anchors before the frame, so a hidden tab never holds it back", async () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    const before = f.client.getMap("comments").get(anchorKey(tid));
    f.editor.commands.setTextSelection(10);
    f.editor.commands.setNode("heading", { level: 2 });
    // No frame runs (the test's `schedule` never fires), only microtasks.
    await Promise.resolve();
    expect(f.client.getMap("comments").get(anchorKey(tid))).not.toBe(before);
  });

  it("sends one Yjs update when one edit re-anchors many threads", () => {
    const words = Array.from({ length: 50 }, (_, index) => `w${index}`);
    const server = prosemirrorJSONToYDoc(
      createCollabEditor().schema,
      {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: words.join(" ") }],
          },
        ],
      },
      "default",
    );
    const { fixture: f, controller: ctl } = setup(true, server);
    // Past the client rate: a second store on the same doc, without one.
    const bulk = createCommentStore({
      doc: f.client,
      canComment: () => true,
      author: () => authorOf(IDENTITY),
      rates: { threads: 100, messages: 100 },
    });
    const binding = COMMENTS_DEPS.syncBinding(f.editor.state);
    if (!binding) throw new Error("no binding");
    let at = 8;
    for (const word of words) {
      const range = { from: at, to: at + word.length };
      const anchors = createAnchorPair(COMMENTS_DEPS, binding, range);
      if (!anchors || !bulk.create({ anchors, quote: word, body: "n" }).ok) {
        throw new Error("refused");
      }
      at += word.length + 1;
    }
    ctl.flush();
    expect(highlighted(f)).toEqual(words);
    const commentUpdates: unknown[] = [];
    f.client.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === COMMENT_ORIGIN) commentUpdates.push(origin);
    });
    f.editor.commands.setTextSelection(9);
    f.editor.commands.setNode("heading", { level: 2 });
    ctl.flush();
    expect(commentUpdates).toHaveLength(1);
    expect(highlighted(f)).toEqual(words);
  });

  it("waits for the sync binding instead of polling for it", () => {
    let ready = false;
    fixture = createCollabEditor({
      extensions: [
        DecorationHost.configure({ layers: [{ name: "comments", map: true }] }),
      ],
    });
    const f = fixture;
    const writer = attachComments({
      editor: f.editor,
      doc: f.client,
      deps: COMMENTS_DEPS,
      canComment: () => true,
      identity: () => IDENTITY,
      schedule: () => () => {},
      idle: (run) => {
        run();
        return () => {};
      },
    });
    const tid = comment(writer, f);
    writer.destroy();
    const slices: (() => void)[] = [];
    controller = attachComments({
      editor: f.editor,
      doc: f.client,
      deps: {
        ...COMMENTS_DEPS,
        syncBinding: (state) =>
          ready ? COMMENTS_DEPS.syncBinding(state) : null,
      },
      canComment: () => true,
      identity: () => IDENTITY,
      schedule: () => () => {},
      idle: (run) => {
        slices.push(run);
        return () => {};
      },
    });
    for (let index = 0; index < 5 && slices.length; index++) {
      slices.shift()?.();
    }
    expect(slices).toHaveLength(0);
    expect(controller.getSnapshot().ranges.has(tid)).toBe(false);
    ready = true;
    // The next transaction (any) finds the binding and resolves.
    f.editor.commands.setTextSelection(9);
    expect(controller.getSnapshot().ranges.has(tid)).toBe(true);
  });

  it("resolves on open in idle slices that a busy thread can't starve", () => {
    const { fixture: f, controller: ctl } = setup();
    ctl.destroy();
    controller = null;
    // One slice more than runs at once.
    const bulk = createCommentStore({
      doc: f.client,
      canComment: () => true,
      author: () => authorOf(IDENTITY),
      rates: { threads: 100, messages: 100 },
    });
    const binding = COMMENTS_DEPS.syncBinding(f.editor.state);
    const anchors = binding && createAnchorPair(COMMENTS_DEPS, binding, WORLD);
    if (!anchors) throw new Error("no anchors");
    for (let index = 0; index <= OPEN_SLICE; index++) {
      bulk.create({ anchors, quote: "world", body: "n" });
    }
    const real = {
      request: globalThis.requestIdleCallback,
      cancel: globalThis.cancelIdleCallback,
    };
    const options: (IdleRequestOptions | undefined)[] = [];
    globalThis.requestIdleCallback = ((
      _run: IdleRequestCallback,
      opts?: IdleRequestOptions,
    ) => {
      options.push(opts);
      return 1;
    }) as typeof requestIdleCallback;
    globalThis.cancelIdleCallback = () => {};
    try {
      controller = attachComments({
        editor: f.editor,
        doc: f.client,
        deps: COMMENTS_DEPS,
        canComment: () => true,
        identity: () => IDENTITY,
      });
      // The first slice runs at once; the second waits for idle time, or
      // for the timeout.
      expect(options).toEqual([{ timeout: IDLE_TIMEOUT_MS }]);
    } finally {
      controller?.destroy();
      controller = null;
      globalThis.requestIdleCallback = real.request;
      globalThis.cancelIdleCallback = real.cancel;
    }
  });

  it("writes nothing from a client that may not comment", () => {
    const server = createCollabEditor().server;
    const writer = setup(true, server);
    const tid = comment(writer.controller, writer.fixture);
    const readerFixture = createCollabEditor({
      server,
      extensions: [
        DecorationHost.configure({ layers: [{ name: "comments", map: true }] }),
      ],
    });
    const reader = attachComments({
      editor: readerFixture.editor,
      doc: readerFixture.client,
      deps: COMMENTS_DEPS,
      canComment: () => false,
      identity: () => IDENTITY,
      schedule: () => () => {},
      idle: (run) => {
        run();
        return () => {};
      },
    });
    try {
      const commentWrites: unknown[] = [];
      readerFixture.client.on("afterTransaction", (tr) => {
        if (tr.origin === COMMENT_ORIGIN) commentWrites.push(tr);
      });
      expect(reader.getSnapshot().ranges.has(tid)).toBe(true);
      expect(reader.createFromSelection("no").ok).toBe(false);
      expect(reader.reattach(tid).ok).toBe(false);
      reader.flush();
      expect(commentWrites).toEqual([]);
    } finally {
      reader.destroy();
      readerFixture.destroy();
    }
  });

  it("leaves no listeners behind after 20 open and close cycles", () => {
    const { fixture: f } = setup();
    controller?.destroy();
    controller = null;
    const callbacks = (
      f.editor as unknown as { callbacks: Record<string, unknown[]> }
    ).callbacks;
    const map = f.client.getMap("comments") as unknown as {
      _eH: { l: unknown[] };
    };
    const baseline = [callbacks.transaction?.length ?? 0, map._eH.l.length];
    for (let cycle = 0; cycle < 20; cycle++) {
      const ctl = attachComments({
        editor: f.editor,
        doc: f.client,
        deps: COMMENTS_DEPS,
        canComment: () => true,
        identity: () => IDENTITY,
      });
      ctl.destroy();
    }
    expect([callbacks.transaction?.length ?? 0, map._eH.l.length]).toEqual(
      baseline,
    );
    expect(highlighted(f)).toEqual([]);
  });
});

describe("comments controller: the UI's tints (P4.10)", () => {
  const classesOf = (f: CollabEditorFixture) =>
    [...f.editor.view.dom.querySelectorAll(".comment-range")].map(
      (node) => `${node.textContent}:${node.className}`,
    );

  it("draws the draft with its own tint and maps it through typing before it", () => {
    const { fixture: f, controller: ctl } = setup();
    ctl.setDraft(WORLD);
    expect(classesOf(f)).toEqual(["world:comment-range comment-range--draft"]);
    // Typing before the range moves it; the draft follows.
    f.editor.commands.insertContentAt(8, "big ");
    expect(ctl.draftRange()).toEqual({ from: 18, to: 23 });
    expect(f.editor.state.doc.textBetween(18, 23)).toBe("world");
    // Posting on the draft's range clears it.
    const result = ctl.createFromSelection("On the draft", ctl.draftRange());
    expect(result.ok).toBe(true);
    expect(ctl.draftRange()).toBeNull();
    expect(classesOf(f)).toEqual(["world:comment-range"]);
  });

  it("keeps the draft on its text when a collaborator edits its paragraph", () => {
    const { fixture: f, controller: ctl } = setup();
    ctl.setDraft(WORLD);
    // A remote change replaces the whole paragraph in ProseMirror, so a
    // mapping alone would collapse the draft; Yjs knows where it went.
    f.remote((fragment) => {
      const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(0, "remote ");
      text.insert(text.length, " and more");
    });
    ctl.flush();
    const range = ctl.draftRange();
    expect(range).not.toBeNull();
    expect(
      f.editor.state.doc.textBetween(range?.from ?? 0, range?.to ?? 0),
    ).toBe("world");
    expect(classesOf(f)).toEqual(["world:comment-range comment-range--draft"]);
    // Still posts on its text.
    const result = ctl.createFromSelection("After the edit", ctl.draftRange());
    expect(result.ok).toBe(true);
  });

  it("drops the draft once its text is deleted", () => {
    const { fixture: f, controller: ctl } = setup();
    ctl.setDraft(WORLD);
    f.editor.commands.deleteRange(WORLD);
    expect(ctl.draftRange()).toBeNull();
  });

  it("tints the active thread and redraws only when it changes", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    let draws = 0;
    f.editor.on("transaction", ({ transaction }) => {
      if (transaction.getMeta("decorationLayer")) draws++;
    });
    ctl.setActive(tid);
    ctl.setActive(tid);
    expect(draws).toBe(1);
    expect(classesOf(f)).toEqual(["world:comment-range comment-range--active"]);
    ctl.setActive(null);
    expect(classesOf(f)).toEqual(["world:comment-range"]);
  });

  it("finds the innermost thread at a position and cycles with `after`", () => {
    const { fixture: f, controller: ctl } = setup();
    // "hello world": the paragraph's text is 8..19.
    f.editor.commands.setTextSelection({ from: 8, to: 19 });
    const outer = ctl.createFromSelection("Whole line");
    const inner = comment(ctl, f);
    if (!outer.ok) throw new Error(outer.reason);
    expect(ctl.threadAt(15)).toBe(inner);
    expect(ctl.threadAt(15, inner)).toBe(outer.tid);
    expect(ctl.threadAt(15, outer.tid)).toBe(inner);
    expect(ctl.threadAt(9)).toBe(outer.tid);
    // Resolved threads draw nothing and take no clicks.
    ctl.store.setResolved(inner, true);
    expect(ctl.threadAt(15)).toBe(outer.tid);
  });

  it("hides every highlight but the draft while hidden", () => {
    const { fixture: f, controller: ctl } = setup();
    comment(ctl, f);
    ctl.setHidden(true);
    expect(highlighted(f)).toEqual([]);
    ctl.setDraft({ from: 8, to: 13 });
    expect(classesOf(f)).toEqual(["hello:comment-range comment-range--draft"]);
    ctl.setHidden(false);
    expect(highlighted(f)).toEqual(["hello", "world"]);
  });

  it("draws only the threads in its window, plus the active one", () => {
    const { fixture: f, controller: ctl } = setup();
    f.editor.commands.setTextSelection({ from: 8, to: 13 });
    const hello = ctl.createFromSelection("Hello");
    const world = comment(ctl, f);
    if (!hello.ok) throw new Error(hello.reason);
    ctl.setWindow(new Set([world]));
    expect(highlighted(f)).toEqual(["world"]);
    // The active thread is drawn wherever it is.
    ctl.setActive(hello.tid);
    expect(highlighted(f)).toEqual(["hello", "world"]);
    ctl.setActive(null);
    // A thread made while windowed shows at once.
    f.editor.commands.setTextSelection({ from: 1, to: 6 });
    const title = ctl.createFromSelection("Title");
    expect(title.ok).toBe(true);
    expect(highlighted(f)).toEqual(["Title", "world"]);
    // `null` draws every thread again; the same window redraws nothing.
    ctl.setWindow(null);
    expect(highlighted(f)).toEqual(["Title", "hello", "world"]);
    let draws = 0;
    f.editor.on("transaction", ({ transaction }) => {
      if (transaction.getMeta("decorationLayer")) draws++;
    });
    ctl.setWindow(new Set([world]));
    ctl.setWindow(new Set([world]));
    expect(draws).toBe(1);
  });

  it("knows the selection's comment range and this browser's author id", () => {
    const { fixture: f, controller: ctl } = setup();
    f.editor.commands.setTextSelection({ from: 13, to: 19 });
    // Trimmed of the leading space.
    expect(ctl.selectionRange()).toEqual(WORLD);
    expect(ctl.authorId()).toBe(IDENTITY.id);
  });
});

describe("comments controller: typing skips the Yjs check only where it can (P4.10 perf)", () => {
  /** The thread's tracked range and its Yjs resolution, as text offsets. */
  function agreement(
    f: CollabEditorFixture,
    ctl: CommentsController,
    tid: string,
  ) {
    const tracked = ctl.getSnapshot().ranges.get(tid);
    const anchors = ctl.store.map.get(anchorKey(tid)) as Anchors;
    const binding = COMMENTS_DEPS.syncBinding(f.editor.state);
    const resolved = binding && resolveAnchors(COMMENTS_DEPS, binding, anchors);
    return { tracked, resolved };
  }

  /** A seeded generator, so a failure replays. */
  function lcg(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
  }

  it("changes nothing: random typing, deletes and bold give the same ranges and anchors with and without the skip", () => {
    /** One seeded history; returns each step's tracked and resolved ranges. */
    function history(seed: number, skip: boolean) {
      const { fixture: f, controller: ctl } = setup(true, undefined, skip);
      // "hello world" becomes "aaabbbaaabbb": runs on both sides of the range.
      f.editor.commands.insertContentAt({ from: 8, to: 19 }, "aaabbbaaabbb");
      ctl.flush();
      // The thread is on the middle "aaa" (text 6..9).
      f.editor.commands.setTextSelection({ from: 14, to: 17 });
      const made = ctl.createFromSelection("Runs");
      if (!made.ok) throw new Error(made.reason);
      const random = lcg(seed);
      const steps: unknown[] = [];
      /** Where the last delete was: typing often follows there (#330 review). */
      let deletedAt: number | null = null;
      for (let step = 0; step < 80; step++) {
        const size = f.editor.state.doc.child(1).content.size;
        const roll = random();
        const pick = random();
        const span = random();
        const char = random() < 0.5 ? "a" : "b";
        if (roll < 0.15 && size > 2) {
          // Delete one or two characters (a range's last one included).
          const from = 8 + Math.floor(pick * (size - 1));
          f.editor.commands.deleteRange({
            from,
            to: Math.min(8 + size, from + 1 + Math.floor(span * 2)),
          });
          deletedAt = from;
        } else if (roll < 0.4 && size > 2) {
          // Bold or unbold a span: format items between characters.
          const from = 8 + Math.floor(pick * (size - 1));
          f.editor.commands.setTextSelection({
            from,
            to: Math.min(8 + size, from + 1 + Math.floor(span * 3)),
          });
          f.editor.commands.toggleBold();
          deletedAt = null;
        } else {
          const at =
            deletedAt !== null && span < 0.5
              ? deletedAt
              : 8 + Math.floor(pick * (size + 1));
          f.editor.commands.insertContentAt(at, char);
          deletedAt = null;
        }
        ctl.flush();
        steps.push(agreement(f, ctl, made.tid));
      }
      ctl.destroy();
      controller = null;
      f.destroy();
      fixture = null;
      return steps;
    }
    for (let seed = 1; seed <= 150; seed++) {
      const checked = history(seed, false);
      const skipped = history(seed, true);
      for (let step = 0; step < checked.length; step++) {
        expect({ seed, step, ...(skipped[step] as object) }).toEqual({
          seed,
          step,
          ...(checked[step] as object),
        });
      }
    }
    // 150 seeds × 2 histories × 80 steps: about 3–4 s alone, over 10 s on a
    // loaded CI runner in the parallel pass. It checks results, not time.
  }, 60_000);

  it("skips only insertions at or after the range's end", async () => {
    const { insertionKeepsAnchors } = await import("@/lib/comments/reanchor");
    const range = { from: 10, to: 15 };
    const typed = (at: number, text: string) => ({
      at,
      end: at + text.length,
      text,
      splitsPair: false,
    });
    // At or after the end: safe, even in a run of equal characters.
    expect(insertionKeepsAnchors(typed(15, "x"), range)).toBe(true);
    expect(insertionKeepsAnchors(typed(20, "a"), range)).toBe(true);
    // Before the start (the fuzz found one that landed inside) or inside:
    // checked.
    expect(insertionKeepsAnchors(typed(5, "x"), range)).toBe(false);
    expect(insertionKeepsAnchors(typed(10, "x"), range)).toBe(false);
    expect(insertionKeepsAnchors(typed(12, "x"), range)).toBe(false);
    // Next to a lone high surrogate: checked.
    expect(
      insertionKeepsAnchors({ ...typed(20, "x"), splitsPair: true }, range),
    ).toBe(false);
  });

  for (const variant of ["bold-before-last", "bold-last", "plain"]) {
    it(`typing at the end after its last character was deleted (${variant}, #330 review)`, () => {
      const { fixture: f, controller: ctl } = setup();
      f.editor.commands.insertContentAt(19, " end");
      ctl.flush();
      if (variant === "bold-before-last") {
        f.editor.commands.setTextSelection({ from: 14, to: 18 });
        f.editor.commands.toggleBold();
      } else if (variant === "bold-last") {
        f.editor.commands.setTextSelection({ from: 18, to: 19 });
        f.editor.commands.toggleBold();
      }
      ctl.flush();
      const tid = comment(ctl, f);
      expect(rangeText(ctl, tid, f)).toBe("world");
      // The end anchor's "d" becomes a tombstone, then "Z" is typed there.
      f.editor.commands.deleteRange({ from: 18, to: 19 });
      ctl.flush();
      f.editor.commands.insertContentAt(18, "Z");
      ctl.flush();
      const { tracked, resolved } = agreement(f, ctl, tid);
      expect(resolved).toEqual(tracked ?? null);
      expect(rangeText(ctl, tid, f)).toBe("worl");
    });
  }

  it("typing where a whole range was deleted keeps tracked and Yjs equal", () => {
    for (const bold of [false, true]) {
      const { fixture: f, controller: ctl } = setup();
      f.editor.commands.insertContentAt(19, " end");
      if (bold) {
        f.editor.commands.setTextSelection({ from: 12, to: 14 });
        f.editor.commands.toggleBold();
      }
      ctl.flush();
      const tid = comment(ctl, f);
      f.editor.commands.deleteRange({ from: 14, to: 19 });
      ctl.flush();
      f.editor.commands.insertContentAt(14, "Z");
      ctl.flush();
      const { tracked, resolved } = agreement(f, ctl, tid);
      // Fully deleted: no range on either side, or the same one.
      expect(resolved ?? null).toEqual(tracked ?? null);
      ctl.destroy();
      controller = null;
      f.destroy();
      fixture = null;
    }
  });

  it("still re-resolves after a collaborator's edit and after undo", () => {
    const { fixture: f, controller: ctl } = setup();
    const tid = comment(ctl, f);
    f.remote((fragment) => {
      const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(0, "remote ");
    });
    ctl.flush();
    expect(rangeText(ctl, tid, f)).toBe("world");
    // Typing after the range, then deleting the range and undoing it.
    f.editor.commands.insertContentAt(
      f.editor.state.doc.child(1).nodeSize + 6,
      "!",
    );
    ctl.flush();
    const { tracked } = agreement(f, ctl, tid);
    f.editor.commands.deleteRange(tracked ?? WORLD);
    ctl.flush();
    f.editor.commands.undo();
    ctl.flush();
    expect(rangeText(ctl, tid, f)).toBe("world");
  });
});

describe("comments controller: a pending click before a redraw (#381)", () => {
  it("lets ProseMirror read the DOM selection before each highlight redraw", () => {
    const { editor } = setup();
    const order: string[] = [];
    const view = editor.view as unknown as {
      domObserver: { flush: () => void };
      dispatch: (tr: unknown) => void;
    };
    const flush = view.domObserver.flush.bind(view.domObserver);
    view.domObserver.flush = () => {
      order.push("flush");
      flush();
    };
    const dispatch = view.dispatch.bind(view);
    view.dispatch = (tr) => {
      const metas = Object.keys((tr as { meta: object }).meta);
      order.push(`dispatch:${metas.join(",")}`);
      dispatch(tr);
    };
    // Hide, then show: two redraws.
    controller?.setHidden(true);
    controller?.setHidden(false);
    const redraws = order.filter((step) => step.includes("decorationLayer"));
    expect(redraws).toHaveLength(2);
    // Every redraw comes right after a flush.
    for (const [at, step] of order.entries())
      if (step.includes("decorationLayer")) expect(order[at - 1]).toBe("flush");
  });
});
