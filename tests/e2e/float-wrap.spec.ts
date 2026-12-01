import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

/**
 * Text wraps around a floated image (Wrap left / right) with the
 * off-screen block rules on (LD1, #312): the blocks after a float stay out
 * of `content-visibility: auto` only while the editor root has
 * `has-floats`, which CaretBlockVisible sets while a top-level block
 * floats. A contained block would sit beside the float as a whole (every
 * line starting right of it); a wrapping one returns to the left edge once
 * it is below the image.
 *
 * Not here: a pasted image. Pasting an image inserts nothing in the web
 * sandbox, even the editor's own copy (its copied HTML doesn't parse back
 * into an image), so there is no paste path to test; an inserted float is
 * covered by the collaborator's change below and CaretBlockVisible's unit
 * tests.
 */

const IMAGE_SVG = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#c8d6e5"/></svg>',
);
const IMAGE_SRC = `data:image/svg+xml,${IMAGE_SVG}`;
const LONG_TEXT = Array.from(
  { length: 14 },
  (_, i) =>
    `Sentence ${i + 1} of a paragraph long enough to run well past the floated image beside it.`,
).join(" ");

const text = (value: string) => [{ type: "text", text: value }];
const floated = (float: string) => ({
  type: "image",
  attrs: {
    src: IMAGE_SRC,
    alt: "Floated image",
    width: 160,
    height: 120,
    float,
    display: "block",
    clear: "none",
    margin: "0 1em 0.5em 0",
  },
});
const docWith = (...blocks: object[]) => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: text("Float wrap") },
    ...blocks,
    { type: "paragraph", content: text(LONG_TEXT) },
  ],
});

type WrapState = {
  hasFloats: boolean;
  floats: boolean;
  /** The first line of the paragraph after the float starts right of it. */
  firstBeside: boolean;
  /** A line below the image starts back at the content column's left edge. */
  wrapsBack: boolean;
};

/**
 * The wrap state, with the caret in the title: the caret's block is always
 * kept rendered (`is-caret-block`), so only the float rule can keep the
 * long paragraph uncontained.
 */
function wrapState(page: Page): Promise<WrapState> {
  return page.evaluate(() => {
    (
      window as unknown as {
        __tiptap_editor: {
          commands: { setTextSelection(pos: number): boolean };
        };
      }
    ).__tiptap_editor.commands.setTextSelection(1);
    const editor = document.querySelector(".tiptap") as HTMLElement;
    const image = editor.querySelector<HTMLElement>(
      ':scope > [style*="float: left"], :scope > [style*="float: right"]',
    );
    const paragraph = editor.lastElementChild as HTMLElement;
    const state = {
      hasFloats: editor.classList.contains("has-floats"),
      floats: image !== null,
      firstBeside: false,
      wrapsBack: false,
    };
    if (!image) return state;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const lines = [...range.getClientRects()];
    const box = image.getBoundingClientRect();
    // The content column's left edge (the title's), not the paragraph's
    // own: a contained paragraph is a narrowed box beside the float, so its
    // lines start at its own left edge even below the image.
    const left = (
      editor.firstElementChild as HTMLElement
    ).getBoundingClientRect().left;
    state.firstBeside = (lines[0]?.left ?? 0) >= box.right - 1;
    state.wrapsBack = lines.some(
      (line) => line.top >= box.bottom - 1 && Math.abs(line.left - left) < 2,
    );
    return state;
  });
}

const WRAPPED: WrapState = {
  hasFloats: true,
  floats: true,
  firstBeside: true,
  wrapsBack: true,
};

/** Sets the image's float through the editor, as the media toolbar does. */
function setFloat(page: Page, float: "left" | "none") {
  return page.evaluate((value) => {
    const editor = (window as unknown as { __tiptap_editor: TiptapLike })
      .__tiptap_editor;
    let at = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === "image") at = offset;
    });
    editor.view.dispatch(editor.state.tr.setNodeAttribute(at, "float", value));
  }, float);
}

type TiptapLike = {
  state: {
    doc: {
      forEach(
        fn: (node: { type: { name: string } }, offset: number) => void,
      ): void;
    };
    tr: {
      setNodeAttribute(pos: number, name: string, value: unknown): unknown;
    };
  };
  view: { dispatch(tr: unknown): void };
};

test.describe("text wraps around a floated image", () => {
  test("a floated image in the document", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.goto();
    await editor.waitForSync();
    await editor.setContent(docWith(floated("left")));
    await expect.poll(() => wrapState(page)).toEqual(WRAPPED);
  });

  test("the float removed and added again", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.goto();
    await editor.waitForSync();
    await editor.setContent(docWith(floated("left")));
    await expect.poll(() => wrapState(page)).toEqual(WRAPPED);

    await setFloat(page, "none");
    await expect
      .poll(() => wrapState(page))
      .toMatchObject({ hasFloats: false, floats: false });

    await setFloat(page, "left");
    await expect.poll(() => wrapState(page)).toEqual(WRAPPED);
  });

  test("a floated image a collaborator adds", async ({ browser }) => {
    const docId = `float-wrap-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      const editorA = new EditorPage(pageA);
      await editorA.goto(docId);
      await editorA.waitForSync();
      await editorA.setContent(docWith(floated("none")));
      await expect
        .poll(() => wrapState(pageA))
        .toMatchObject({ hasFloats: false, floats: false });

      const editorB = new EditorPage(pageB);
      await editorB.goto(docId);
      await editorB.waitForSync();
      await expect(pageB.locator(".tiptap img")).toHaveCount(1);
      await setFloat(pageB, "left");

      await expect.poll(() => wrapState(pageA)).toEqual(WRAPPED);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
