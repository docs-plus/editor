/**
 * Keyboard access to task boxes (#503): the toggle helper the registry's
 * `list.toggleTask` and Mod-Alt-Enter share, and the box's own keys. The
 * browser behaviour (focus moves, Escape's caret) is in
 * `tests/e2e/task-list.spec.ts`.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { Editor, Extension, JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { KeyboardTaskItem } from "@/extensions/task-item/task-item";
import { taskItemPosAt, toggleTask } from "@/extensions/task-item/toggle-task";

import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "../../helpers/create-test-editor";
import { posInside } from "../../helpers/document-builders";

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (value: string): JSONContent => ({
  type: "paragraph",
  content: [text(value)],
});
const task = (
  checked: boolean,
  value: string,
  ...nested: JSONContent[]
): JSONContent => ({
  type: "taskItem",
  attrs: { checked },
  content: [paragraph(value), ...nested],
});

const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    {
      type: "taskList",
      content: [
        task(false, "Outer", {
          type: "taskList",
          content: [task(false, "Inner")],
        }),
        task(false, "Coded", { type: "codeBlock", content: [text("code")] }),
      ],
    },
    paragraph("Plain"),
  ],
};

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function make(): Editor {
  editor = createTestEditor({
    content: DOC,
    // The shared test editor has Tiptap's own task item: swap it for ours.
    extensions: [
      ...DEFAULT_EXTENSIONS.filter((each) => each.name !== "taskItem"),
      KeyboardTaskItem.configure({ nested: true }),
    ] as Extension[],
  });
  return editor;
}

function caretIn(target: Editor, value: string): void {
  const pos = posInside(target, value) + 1;
  target.view.dispatch(
    target.state.tr.setSelection(TextSelection.create(target.state.doc, pos)),
  );
}

/** Each task's own text and whether it is done, in document order. */
function tasks(target: Editor): [string, boolean][] {
  const found: [string, boolean][] = [];
  target.state.doc.descendants((node) => {
    if (node.type.name === "taskItem")
      found.push([node.firstChild?.textContent ?? "", node.attrs.checked]);
  });
  return found;
}

function box(target: Editor, value: string): HTMLInputElement {
  const item = [...target.view.dom.querySelectorAll("li")].find(
    (li) => li.querySelector(":scope > div > p")?.textContent === value,
  );
  const input = item?.querySelector(":scope > label > input");
  if (!input) throw new Error(`no box for ${value}`);
  return input as HTMLInputElement;
}

const key = (target: HTMLElement, value: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: value,
      bubbles: true,
      cancelable: true,
    }),
  );

describe("taskItemPosAt", () => {
  it("finds the innermost task whose text holds the caret", () => {
    const target = make();
    caretIn(target, "Inner");
    const pos = taskItemPosAt(target.state.selection.$from);
    expect(target.state.doc.nodeAt(pos ?? -1)?.firstChild?.textContent).toBe(
      "Inner",
    );
  });

  it("finds none outside a task or in a task's code block", () => {
    const target = make();
    caretIn(target, "Plain");
    expect(taskItemPosAt(target.state.selection.$from)).toBeNull();
    caretIn(target, "code");
    expect(taskItemPosAt(target.state.selection.$from)).toBeNull();
  });
});

describe("toggleTask", () => {
  it("flips only the caret's task, and back", () => {
    const target = make();
    caretIn(target, "Inner");
    expect(toggleTask(target)).toBe(true);
    expect(tasks(target)).toEqual([
      ["Outer", false],
      ["Inner", true],
      ["Coded", false],
    ]);
    expect(toggleTask(target)).toBe(true);
    expect(tasks(target)).toEqual([
      ["Outer", false],
      ["Inner", false],
      ["Coded", false],
    ]);
  });

  it("changes nothing outside a task", () => {
    const target = make();
    caretIn(target, "Plain");
    const before = target.state.doc;
    expect(toggleTask(target)).toBe(false);
    expect(target.state.doc).toBe(before);
  });
});

describe("the box", () => {
  it("is out of the Tab order", () => {
    const target = make();
    for (const input of target.view.dom.querySelectorAll("label > input"))
      expect((input as HTMLInputElement).tabIndex).toBe(-1);
  });

  it("keeps Tab and Shift-Tab from the editor's keys", () => {
    const target = make();
    // The caret where Tab would sink the task, Shift-Tab lift it.
    caretIn(target, "Inner");
    const before = target.state.doc;
    const input = box(target, "Outer");
    for (const shiftKey of [false, true]) {
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      // Left to the browser, which moves focus.
      expect(event.defaultPrevented).toBe(false);
    }
    expect(target.state.doc).toBe(before);
  });

  it("toggles its own task on Space", () => {
    const target = make();
    caretIn(target, "Plain");
    expect(key(box(target, "Outer"), " ")).toBe(false);
    expect(tasks(target)).toEqual([
      ["Outer", true],
      ["Inner", false],
      ["Coded", false],
    ]);
  });

  it("does not toggle on Space in a read-only editor", () => {
    const target = make();
    target.setEditable(false);
    key(box(target, "Outer"), " ");
    expect(tasks(target)).toEqual([
      ["Outer", false],
      ["Inner", false],
      ["Coded", false],
    ]);
  });
});
