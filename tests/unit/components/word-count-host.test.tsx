import { afterEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { act } from "react";

import {
  countEditor,
  openWordCount,
} from "@/components/word-count/word-count-host";
import { createTestEditor } from "@/tests/helpers/create-test-editor";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The word count surface (details spec E3): counted once when it opens,
 * the selection beside the document when there is one.
 */
let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function setup(): Editor {
  editor = createTestEditor({
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "My title" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "One two three" }],
        },
      ],
    },
  });
  return editor;
}

describe("countEditor", () => {
  it("counts the whole document at a caret", () => {
    const target = setup();
    expect(countEditor(target)).toEqual({
      document: { words: 5, characters: 21, charactersWithoutSpaces: 18 },
      selection: null,
      // No Linked from section on this page (the web sandbox has none).
      linkedFrom: null,
    });
  });

  it("names how many documents link here when Linked from is shown (LK4)", () => {
    const target = setup();
    const section = document.createElement("section");
    section.id = "linked-from";
    section.dataset.count = "3";
    document.body.append(section);
    try {
      expect(countEditor(target).linkedFrom).toBe(3);
    } finally {
      section.remove();
    }
  });

  it("counts the selection beside the document", () => {
    const target = setup();
    // "two three" in the paragraph.
    const start = target.state.doc.firstChild?.nodeSize ?? 0;
    target.view.dispatch(
      target.state.tr.setSelection(
        TextSelection.create(target.state.doc, start + 5, start + 14),
      ),
    );
    expect(countEditor(target).selection).toEqual({
      words: 2,
      characters: 9,
      charactersWithoutSpaces: 8,
    });
  });
});

/**
 * Closes any sheet a test left open, even after a failed assertion: a sheet
 * left open keeps updating after this file, and a later file that clears
 * <body> made that React commit throw inside another file's test
 * (link-picker.test.ts, serial runs).
 */
async function closeOpenSheet() {
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) return;
  await act(async () => {
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await waitFor(() =>
    document.querySelector('[role="dialog"]') ? null : true,
  );
}

describe("openWordCount", () => {
  afterEach(closeOpenSheet);

  it("opens a sheet when no ⋯ is on screen, with each figure", async () => {
    const target = setup();
    await act(async () => {
      await openWordCount(target);
    });
    const dialog = await waitFor(() =>
      document.querySelector('[role="dialog"]'),
    );
    expect(dialog.textContent).toContain("Word count");
    expect(dialog.textContent).toContain("In this document");
    const figures = Object.fromEntries(
      [...dialog.querySelectorAll("dd")].map((dd) => [
        dd.getAttribute("data-count"),
        dd.textContent,
      ]),
    );
    expect(figures).toEqual({
      words: "5",
      characters: "21",
      charactersWithoutSpaces: "18",
    });
  });
});

async function waitFor<T>(find: () => T | null): Promise<T> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = find();
    if (found) return found;
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  throw new Error("not found");
}
