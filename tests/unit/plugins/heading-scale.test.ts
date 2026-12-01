import { afterEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";

import { headingScalePluginKey } from "@/extensions/heading-scale";
import { createTestEditor } from "@/tests/helpers/create-test-editor";

type Block = Record<string, unknown>;

const heading = (level: number, text = `H${level}`): Block => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});
const paragraph = (text = "Body"): Block => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const docOf = (...content: Block[]) => ({ type: "doc", content });

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

/**
 * The size each top-level heading gets on screen, read from the DOM the way
 * the stylesheet resolves it: its own `--hd-size` (a decoration) if any,
 * else the root's `--hd-l<level>`.
 */
function effectiveSizes(instance: Editor): string[] {
  const root = instance.view.dom.getAttribute("style") ?? "";
  const levels = new Map(
    [...root.matchAll(/--hd-l(\d): ([^;]+?)(?:;|$)/g)].map((m) => [
      Number(m[1]),
      m[2].trim(),
    ]),
  );
  return [...instance.view.dom.children]
    .filter((el) => /^H[1-6]$/.test(el.tagName))
    .map((el) => {
      const own = /--hd-size: ([^;]+)/.exec(el.getAttribute("style") ?? "");
      return own
        ? own[1].trim()
        : (levels.get(Number(el.tagName[1])) ?? "(fallback)");
    });
}

/** The sizes before LD1: every top-level heading decorated (the oracle). */
function expectedSizes(levels: readonly number[]): string[] {
  const sections: number[][] = [];
  for (const level of levels) {
    if (level === 1 || sections.length === 0) sections.push([]);
    sections[sections.length - 1].push(level);
  }
  return sections.flatMap((section) => {
    const distinct = [...new Set(section)].sort((a, b) => a - b);
    return section.map((level) => {
      const rank = distinct.indexOf(level);
      const size =
        distinct.length === 1
          ? 20
          : 20 - (rank * (20 - 12)) / (distinct.length - 1);
      return `calc(${Number(size.toFixed(2))} * var(--hd-unit, 1em) / 12)`;
    });
  });
}

const decorationCount = (instance: Editor) =>
  headingScalePluginKey.getState(instance.state)?.decorations.find().length ??
  0;

describe("HeadingScale sizes", () => {
  it("sizes in twelfths of --hd-unit (the page text, or 16 px for pt)", () => {
    editor = createTestEditor({
      content: docOf(heading(1), heading(2), heading(4)),
    });
    expect(effectiveSizes(editor)).toEqual([
      "calc(20 * var(--hd-unit, 1em) / 12)",
      "calc(16 * var(--hd-unit, 1em) / 12)",
      "calc(12 * var(--hd-unit, 1em) / 12)",
    ]);
  });

  it("same rank count → same visual sizing: H1>H2>H4 vs H1>H3>H5", () => {
    editor = createTestEditor({
      content: docOf(heading(1), heading(2), heading(4)),
    });
    const first = effectiveSizes(editor);
    editor.destroy();
    editor = createTestEditor({
      content: docOf(heading(1), heading(3), heading(5)),
    });
    expect(effectiveSizes(editor)).toEqual(first);
  });

  it("one section: the sizes go on the root and no heading is decorated", () => {
    const blocks = [heading(1)];
    for (let i = 0; i < 1000; i++)
      blocks.push(heading(2 + (i % 3)), paragraph(`Body ${i}`));
    editor = createTestEditor({ content: docOf(...blocks) });
    expect(decorationCount(editor)).toBe(0);
    expect(editor.view.dom.getAttribute("style")).toContain("--hd-l2:");
    expect(effectiveSizes(editor)).toEqual(
      expectedSizes([
        1,
        ...Array.from({ length: 1000 }, (_, i) => 2 + (i % 3)),
      ]),
    );
  });

  it("decorates only the headings a minority section sizes differently", () => {
    // Section 1 (5 headings): H1 H2 H3 H4 H4. Section 2 (2): H1 H3.
    editor = createTestEditor({
      content: docOf(
        heading(1),
        heading(2),
        heading(3),
        heading(4),
        heading(4),
        heading(1),
        heading(3),
      ),
    });
    expect(effectiveSizes(editor)).toEqual(
      expectedSizes([1, 2, 3, 4, 4, 1, 3]),
    );
    // Section 2's H1 has section 1's size (20); its H3 doesn't (12 vs 14.67).
    expect(decorationCount(editor)).toBe(1);
  });

  it("matches the per-heading sizes for random documents, before and after edits", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let run = 0; run < 150; run++) {
      const levels = [1];
      for (let i = 0, n = 1 + Math.floor(random() * 25); i < n; i++)
        levels.push(1 + Math.floor(random() * 6));
      const blocks = levels.flatMap((level) =>
        random() < 0.5 ? [heading(level)] : [heading(level), paragraph()],
      );
      // A nested heading never gets a size of its own.
      blocks.push({ type: "blockquote", content: [heading(2, "Nested")] });
      editor = createTestEditor({ content: docOf(...blocks) });
      expect(effectiveSizes(editor)).toEqual(expectedSizes(levels));
      const quote = editor.view.dom.querySelector("blockquote h2");
      expect(quote?.getAttribute("style") ?? "").not.toContain("--hd-size");

      // A structural edit: one more heading after the first block.
      const level = 1 + Math.floor(random() * 6);
      editor.commands.insertContentAt(
        editor.state.doc.child(0).nodeSize,
        heading(level, "Inserted"),
      );
      expect(effectiveSizes(editor)).toEqual(
        expectedSizes([levels[0], level, ...levels.slice(1)]),
      );
      editor.destroy();
      editor = undefined;
    }
  });

  it("typing in body text maps the state without a rebuild", () => {
    editor = createTestEditor({
      content: docOf(heading(1), paragraph(), heading(2), paragraph()),
    });
    // A keystroke: text inserted inside the first paragraph. The first one
    // also lets the test editor's stock TOC plugin give the headings ids
    // (a structural change); the second is plain typing.
    const inParagraph = editor.state.doc.child(0).nodeSize + 2;
    editor.view.dispatch(editor.state.tr.insertText("x", inParagraph));
    const before = headingScalePluginKey.getState(editor.state);
    editor.view.dispatch(editor.state.tr.insertText("y", inParagraph));
    const after = headingScalePluginKey.getState(editor.state);
    expect(after?.rootStyle).toBe(before?.rootStyle);
    expect(after).toBe(before);
  });

  it("adding a heading rebuilds the sizes", () => {
    editor = createTestEditor({
      content: docOf(heading(1), paragraph()),
    });
    expect(effectiveSizes(editor)).toEqual(expectedSizes([1]));
    editor.commands.insertContentAt(editor.state.doc.content.size, heading(2));
    expect(effectiveSizes(editor)).toEqual(expectedSizes([1, 2]));
  });

  it("deleting a whole heading re-sizes the sections it merges", () => {
    // Section 1: H1 H2 H4 (20, 16, 12). Section 2: H1 H3. Deleting the
    // second H1 merges them: H1 H2 H4 H3, so H2 becomes 17.33.
    editor = createTestEditor({
      content: docOf(
        heading(1),
        heading(2),
        heading(4),
        heading(1, "B"),
        heading(3),
      ),
    });
    // A first edit lets the test editor's stock TOC plugin give the
    // headings ids (a rebuild); the delete below is then mapped or rebuilt
    // on its own merits.
    editor.view.dispatch(editor.state.tr.insertText("x", 2));
    let at = 0;
    for (let i = 0; i < 3; i++) at += editor.state.doc.child(i).nodeSize;
    const size = editor.state.doc.child(3).nodeSize;
    // One ReplaceStep between top-level blocks, as deleting a node selection makes.
    editor.view.dispatch(editor.state.tr.delete(at, at + size));
    expect(effectiveSizes(editor)).toEqual(expectedSizes([1, 2, 4, 3]));
    expect(effectiveSizes(editor)[1]).toBe(
      "calc(17.33 * var(--hd-unit, 1em) / 12)",
    );
  });

  it("drops a level's root size when no heading has it any more", () => {
    editor = createTestEditor({ content: docOf(heading(1), heading(2)) });
    expect(editor.view.dom.getAttribute("style")).toContain("--hd-l2:");
    const pos = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "level", 3));
    const style = editor.view.dom.getAttribute("style") ?? "";
    expect(style).toContain("--hd-l3:");
    expect(style).not.toContain("--hd-l2:");
    expect(effectiveSizes(editor)).toEqual(expectedSizes([1, 3]));
  });
});
