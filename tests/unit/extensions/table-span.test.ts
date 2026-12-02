/**
 * Table cell spans stay within the HTML table model's limits (#397): a
 * `colspan="5000000"` froze the tab for 13 s (prosemirror-tables maps
 * `width × height` and the table view draws a `<col>` per column). Parse
 * clamps paste and import; `TableSpanGuard` clamps what arrives through
 * Yjs or `setContent`, without writing to Yjs from a remote change or a
 * read-only window. Values over the cap are kept modest (20,000), so a
 * regression fails in seconds instead of hanging the run.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { unmergeTable } from "@/lib/headless/markdown-render";
import {
  MAX_TABLE_COLSPAN,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
} from "@/lib/table-span";

const HUGE = 20_000;
/** Over the rowspan cap; rows past the table's end cost nothing to map. */
const HUGE_ROWS = 70_000;

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (
  type: "tableCell" | "tableHeader",
  attrs: Record<string, unknown>,
  value = "x",
): JSONContent => ({
  type,
  attrs,
  content: [{ type: "paragraph", content: [text(value)] }],
});
const table = (...rows: JSONContent[][]): JSONContent => ({
  type: "table",
  content: rows.map((content) => ({ type: "tableRow", content })),
});
const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    ...blocks,
  ],
});

/** Every cell's `[colspan, rowspan]`, in document order. */
function spans(doc: {
  descendants(f: (n: { type: { name: string }; attrs: never }) => void): void;
}) {
  const out: unknown[][] = [];
  doc.descendants((node) => {
    const { type, attrs } = node as unknown as {
      type: { name: string };
      attrs: Record<string, unknown>;
    };
    if (type.name === "tableCell" || type.name === "tableHeader")
      out.push([attrs.colspan, attrs.rowspan]);
  });
  return out;
}

describe("normalizeSpan", () => {
  it("keeps spans in range and reads numeric strings", () => {
    expect(normalizeSpan(3, MAX_TABLE_COLSPAN)).toBe(3);
    expect(normalizeSpan("7", MAX_TABLE_COLSPAN)).toBe(7);
    expect(normalizeSpan(2.9, MAX_TABLE_COLSPAN)).toBe(2);
  });

  it("caps at the HTML table model's limits", () => {
    expect(MAX_TABLE_COLSPAN).toBe(1000);
    expect(MAX_TABLE_ROWSPAN).toBe(65534);
    expect(normalizeSpan(5_000_000, MAX_TABLE_COLSPAN)).toBe(1000);
    expect(normalizeSpan("5000000", MAX_TABLE_ROWSPAN)).toBe(65534);
    expect(normalizeSpan(Number.POSITIVE_INFINITY, MAX_TABLE_COLSPAN)).toBe(1);
  });

  it("reads anything that isn't a positive number as 1", () => {
    for (const value of [null, undefined, 0, -4, Number.NaN, "", "wide", {}])
      expect(normalizeSpan(value, MAX_TABLE_COLSPAN)).toBe(1);
  });
});

describe("parse (paste and import)", () => {
  it("clamps colspan and rowspan on td and th", () => {
    const schema = getHeadlessSchema();
    const html =
      '<table><tr><th colspan="5000000">h</th></tr><tr><td colspan="5000000" rowspan="5000000">x</td></tr><tr><td colspan="0" rowspan="abc">y</td></tr></table>';
    const container = document.createElement("div");
    container.innerHTML = html;
    const parsed = PMDOMParser.fromSchema(schema).parseSlice(container).content;
    expect(spans(parsed as never)).toEqual([
      [1000, 1],
      [1000, 65534],
      [1, 1],
    ]);
  });

  it("the editor's schema clamps the same way", () => {
    const schema = getSchema(
      buildDocumentEditorExtensions({
        documentId: "table-span",
        ydoc: new Y.Doc(),
        awareness: {} as Awareness,
        getProvider: () => null,
        canWrite: () => true,
        onFoldChange() {},
        onFilterChange() {},
        onTocUpdate() {},
      }),
    );
    const container = document.createElement("div");
    container.innerHTML =
      '<table><tr><td colspan="5000000" rowspan="70000">x</td></tr></table>';
    const parsed = PMDOMParser.fromSchema(schema).parseSlice(container).content;
    expect(spans(parsed as never)).toEqual([[1000, 65534]]);
  });
});

describe("Markdown export", () => {
  it("unmerges a huge colspan into at most 1,000 cells", () => {
    const out = unmergeTable(
      table([cell("tableCell", { colspan: 5_000_000 })]),
    );
    expect(out.content?.[0]?.content).toHaveLength(MAX_TABLE_COLSPAN);
  });
});

describe("TableSpanGuard", () => {
  let editor: Editor | undefined;
  let awareness: Awareness | undefined;
  afterEach(() => {
    editor?.destroy();
    awareness?.destroy();
    editor = undefined;
    awareness = undefined;
  });

  const extensionsFor = (ydoc: Y.Doc, canWrite: () => boolean) =>
    buildDocumentEditorExtensions({
      documentId: "table-span",
      ydoc,
      awareness: awareness ?? new Awareness(ydoc),
      getProvider: () => null,
      canWrite,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    });

  const seeded = (content: JSONContent) =>
    prosemirrorJSONToYDoc(
      getSchema(extensionsFor(new Y.Doc(), () => true)),
      content,
      "default",
    );

  /** Opens the app's editor on `ydoc`; returns the Yjs updates it makes. */
  async function open(ydoc: Y.Doc, canWrite = () => true) {
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => updates.push(update));
    awareness = new Awareness(ydoc);
    editor = new Editor({
      element: document.createElement("div"),
      extensions: extensionsFor(ydoc, canWrite),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return updates;
  }

  const cellXml = (ydoc: Y.Doc) =>
    ydoc
      .getXmlFragment("default")
      .toString()
      .match(/<tablecell[^>]*>/g);

  const HUGE_DOC = docWith(
    table(
      [cell("tableHeader", { colspan: HUGE }, "h")],
      [cell("tableCell", { colspan: HUGE, rowspan: HUGE_ROWS })],
    ),
  );

  it("a document that already holds a huge span opens clamped, read-only, writing nothing", async () => {
    const ydoc = seeded(HUGE_DOC);
    const before = ydoc.getXmlFragment("default").toString();
    const updates = await open(ydoc, () => false);
    expect(spans(editor?.state.doc as never)).toEqual([
      [1000, 1],
      [1000, MAX_TABLE_ROWSPAN],
    ]);
    // Rendered: one `<col>` per clamped column, not 20,000.
    expect(editor?.view.dom.querySelectorAll("col").length).toBe(1000);
    expect(updates).toHaveLength(0);
    expect(ydoc.getXmlFragment("default").toString()).toBe(before);
  });

  it("a collaborator's huge span is clamped here and healed by the next local edit", async () => {
    const ydoc = seeded(docWith(table([cell("tableCell", {})])));
    const updates = await open(ydoc);
    const before = updates.length;

    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const fragment = remote.getXmlFragment("default");
    const tableXml = fragment.get(1) as Y.XmlElement;
    const rowXml = tableXml.get(0) as Y.XmlElement;
    (rowXml.get(0) as Y.XmlElement).setAttribute(
      "colspan",
      HUGE as unknown as string,
    );
    Y.applyUpdate(
      ydoc,
      Y.encodeStateAsUpdate(remote, Y.encodeStateVector(ydoc)),
    );

    expect(spans(editor?.state.doc as never)).toEqual([[1000, 1]]);
    // Shown clamped without writing back from the remote change.
    expect(updates.length).toBe(before + 1);
    expect(cellXml(ydoc)?.[0]).toContain(`colspan="${HUGE}"`);

    editor?.commands.insertContentAt(1, "My ");
    expect(cellXml(ydoc)?.[0]).toContain('colspan="1000"');
  });

  it("setContent with a huge span is clamped and saved clamped", async () => {
    const ydoc = seeded(docWith());
    await open(ydoc);
    editor?.commands.setContent(HUGE_DOC);
    // The table plugin then trims the rowspan to the table's two rows.
    expect(spans(editor?.state.doc as never)).toEqual([
      [1000, 1],
      [1000, 1],
    ]);
    expect(ydoc.getXmlFragment("default").toString()).not.toContain(`${HUGE}`);
  });

  it("a numeric string span becomes its number", async () => {
    const ydoc = seeded(docWith());
    await open(ydoc);
    editor?.commands.setContent(
      docWith(
        table(
          [cell("tableCell", { colspan: "2" })],
          [cell("tableCell", {}), cell("tableCell", {})],
        ),
      ),
    );
    expect(spans(editor?.state.doc as never)).toEqual([
      [2, 1],
      [1, 1],
      [1, 1],
    ]);
  });

  it("ordinary spans are left alone", async () => {
    const ydoc = seeded(
      docWith(
        table(
          [
            cell("tableCell", { colspan: 2, rowspan: 2 }),
            cell("tableCell", {}),
          ],
          [cell("tableCell", {})],
        ),
      ),
    );
    const updates = await open(ydoc);
    expect(spans(editor?.state.doc as never)).toEqual([
      [2, 2],
      [1, 1],
      [1, 1],
    ]);
    expect(updates).toHaveLength(0);
  });
});
