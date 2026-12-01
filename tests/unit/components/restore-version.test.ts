/**
 * P2.9b: Restore This Version (UX §5.5) and the #216 review: it applies
 * only to the editor bound to the requested document (never one a later
 * open put on screen), says where a document open in another window can
 * be restored, refuses invalid content, and offers Undo only while the
 * restore is still the last step.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { yUndoPluginKey } from "@tiptap/y-tiptap";

import {
  BRING_BACK_COPY,
  restoredMessage,
  restoreVersion,
  waitForEditor,
} from "@/components/desktop/restore-version";
import { getNotice } from "@/lib/announce";

const today = new Date();
const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

type FakeEditor = {
  isDestroyed: boolean;
  isEditable: boolean;
  state: Record<string, unknown>;
  calls: string[];
  commands: { setContent: (json: unknown, options: unknown) => boolean };
  chain: () => { focus: () => { undo: () => { run: () => boolean } } };
};

/** A document editor in the DOM, bound to `docId` like the shell binds it. */
function mountEditor(
  docId: string,
  {
    valid = true,
    undoStack,
    addsStep = true,
  }: { valid?: boolean; undoStack?: unknown[]; addsStep?: boolean } = {},
): FakeEditor {
  const calls: string[] = [];
  // y-tiptap's undo state, as `yUndoPluginKey.getState` reads it.
  const manager = undoStack
    ? { undoStack, stopCapturing: () => undefined }
    : undefined;
  const editor: FakeEditor = {
    isDestroyed: false,
    isEditable: true,
    state: manager
      ? {
          [(yUndoPluginKey as unknown as { key: string }).key]: {
            undoManager: manager,
          },
        }
      : {},
    calls,
    commands: {
      setContent: (_json, options) => {
        calls.push(`setContent ${JSON.stringify(options)}`);
        if (!valid) throw new Error("invalid content");
        if (manager && addsStep) manager.undoStack.push({ restore: true });
        return true;
      },
    },
    chain: () => ({
      focus: () => ({
        undo: () => ({
          run: () => {
            calls.push("undo");
            return true;
          },
        }),
      }),
    }),
  };
  const root = document.createElement("div");
  root.setAttribute("data-document-id", docId);
  const content = document.createElement("div");
  content.className = "document-editor-content";
  const pm = document.createElement("div");
  pm.className = "ProseMirror";
  (pm as unknown as { editor: FakeEditor }).editor = editor;
  content.append(pm);
  root.append(content);
  document.body.append(root);
  return editor;
}

const json = { type: "doc", content: [] };

afterEach(() => {
  document.body.replaceChildren();
});

describe("Restore This Version", () => {
  it("names the document and the day", () => {
    expect(restoredMessage("Q4 plan", iso(today))).toBe(
      "Restored “Q4 plan” to how it was today.",
    );
    const yesterday = new Date(today.getTime() - 86_400_000);
    expect(restoredMessage("", iso(yesterday))).toBe(
      "Restored “Untitled” to how it was yesterday.",
    );
    expect(restoredMessage("Q4 plan", "2020-03-12")).toMatch(
      /^Restored “Q4 plan” to how it was on .*12.*\.$/,
    );
  });

  it("version history: runs beforeApply first, and stops when it says no", async () => {
    const editor = mountEditor("doc-a");
    const order: string[] = [];
    const refused = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: "",
      json,
      message: "Restored “Q4 plan” to “Draft”.",
      open: async () => "opened",
      waitMs: 50,
      beforeApply: async () => {
        order.push("before");
        return false;
      },
    });
    expect(refused).toBe(false);
    expect(editor.calls).toEqual([]);
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: "",
      json,
      message: "Restored “Q4 plan” to “Draft”.",
      open: async () => "opened",
      waitMs: 50,
      beforeApply: async () => {
        order.push(`before ${editor.calls.length}`);
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(order).toEqual(["before", "before 0"]);
    expect(editor.calls).toHaveLength(1);
    expect(getNotice()?.text).toBe("Restored “Q4 plan” to “Draft”.");
  });

  it("version history: restores nothing when the person left during beforeApply", async () => {
    const editor = mountEditor("doc-a");
    let here = true;
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: "",
      json,
      open: async () => "opened",
      waitMs: 50,
      isCurrent: () => here,
      beforeApply: async () => {
        here = false;
        return true;
      },
    });
    expect(ok).toBe(false);
    expect(editor.calls).toEqual([]);
    expect(getNotice()?.text).toBe(
      "You left “Q4 plan”, so nothing was restored.",
    );
  });

  it("gives up waiting when no editor of that document appears", async () => {
    expect(await waitForEditor("doc-a", 30)).toBeNull();
  });

  it("restores into the requested document's editor, with Undo", async () => {
    const editor = mountEditor("doc-a");
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      waitMs: 50,
    });
    expect(ok).toBe(true);
    expect(editor.calls).toEqual([
      'setContent {"emitUpdate":true,"errorOnInvalidContent":true}',
    ]);
    const notice = getNotice();
    expect(notice?.text).toBe("Restored “Q4 plan” to how it was today.");
    notice?.action?.run();
    expect(editor.calls.at(-1)).toBe("undo");
  });

  it("never writes into another document a later open put on screen", async () => {
    const other = mountEditor("doc-b");
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      // Opening "doc-a" was superseded by a newer open of "doc-b".
      open: async () => "superseded",
      waitMs: 50,
    });
    expect(ok).toBe(false);
    expect(other.calls).toEqual([]);
  });

  it("waits for the requested document even when another editor is there", async () => {
    const other = mountEditor("doc-b");
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      waitMs: 50,
    });
    expect(ok).toBe(false);
    expect(other.calls).toEqual([]);
    expect(getNotice()?.text).toBe("Couldn't restore that version.");
  });

  it("content the document already has: no step, so no Undo (#216 review)", async () => {
    const editor = mountEditor("doc-a", {
      undoStack: [{ mine: "last edit" }],
      addsStep: false,
    });
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      waitMs: 50,
    });
    expect(ok).toBe(true);
    const notice = getNotice();
    expect(notice?.text).toBe("“Q4 plan” already matches that version.");
    expect(notice?.action).toBeUndefined();
    expect(editor.calls).not.toContain("undo");
  });

  it("already matching text still says why comments didn't come back (#372 review)", async () => {
    const editor = mountEditor("doc-a", {
      undoStack: [{ mine: "last edit" }],
      addsStep: false,
    });
    // The pane doesn't allow comments (no `data-can-comment="true"`).
    (editor as unknown as { view: { dom: Element } }).view = {
      dom: document.querySelector(
        '[data-document-id="doc-a"] .ProseMirror',
      ) as Element,
    };
    await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      comments: new Map([["t:x", {}]]),
      open: async () => "opened",
      waitMs: 50,
    });
    expect(getNotice()?.text).toBe(
      `“Q4 plan” already matches that version. ${BRING_BACK_COPY.notAllowed}`,
    );
  });

  it("Undo after a restore that added a step reverts it", async () => {
    const editor = mountEditor("doc-a", { undoStack: [{ mine: "edit" }] });
    await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      waitMs: 50,
    });
    getNotice()?.action?.run();
    expect(editor.calls.at(-1)).toBe("undo");
  });

  it("stops waiting quietly once the window shows something else", async () => {
    let shown = true;
    setTimeout(() => {
      shown = false;
    }, 20);
    const before = getNotice();
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      isCurrent: () => shown,
      waitMs: 5_000,
    });
    expect(ok).toBe(false);
    expect(getNotice()).toBe(before);
  });

  it("a document open in another window is restored there", async () => {
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "already_open",
      waitMs: 50,
    });
    expect(ok).toBe(false);
    expect(getNotice()?.text).toBe(
      "“Q4 plan” is open in another window. Restore it there.",
    );
  });

  it("invalid content is refused and reported, never an empty document", async () => {
    mountEditor("doc-a", { valid: false });
    const ok = await restoreVersion({
      docId: "doc-a",
      title: "Q4 plan",
      date: iso(today),
      json,
      open: async () => "opened",
      waitMs: 50,
    });
    expect(ok).toBe(false);
    expect(getNotice()?.text).toBe(
      "That version couldn't be restored: it doesn't fit this document.",
    );
  });
});
