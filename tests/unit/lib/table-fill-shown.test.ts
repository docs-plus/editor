/**
 * Hocus decides which tables windows show from the editor's schema
 * (`lib/table-fill-shown.ts`, #450). Each case compares that decision
 * with a real window's: y-tiptap's projection of a copy, with the same
 * schema (projecting deletes what it drops, so the copy's Yjs is what the
 * window shows, item for item).
 */
import { describe, expect, it } from "bun:test";

import { type Node as PMNode, Schema } from "@tiptap/pm/model";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { holdsTable, shownTables } from "@/lib/table-fill-shown";

type Child = Y.XmlElement | Y.XmlText;

const idOf = (type: Y.XmlElement) =>
  `${type._item?.id.client}:${type._item?.id.clock}`;

/** Each table as Hocus reads it: ids, and whether it is shown as stored. */
function hocus(doc: Y.Doc, schema: Schema) {
  return shownTables(doc.getXmlFragment("default"), schema).map((t) => ({
    id: idOf(t.el),
    whole: t.whole,
    rows: t.rows.map((row) => ({
      id: idOf(row.el),
      cells: row.cells.map(idOf),
    })),
  }));
}

const children = (parent: Y.XmlFragment | Y.XmlElement) => parent.toArray();
const elements = (parent: Y.XmlFragment | Y.XmlElement) =>
  children(parent).filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);

/** Every element in `doc` by id, as stored. */
function byId(doc: Y.Doc): Map<string, Y.XmlElement> {
  const out = new Map<string, Y.XmlElement>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of elements(parent)) {
      out.set(idOf(child), child);
      visit(child);
    }
  };
  visit(doc.getXmlFragment("default"));
  return out;
}

/**
 * Each table a window shows, read from y-tiptap's projection of a copy:
 * the copy's Yjs keeps exactly what the window shows. A table is shown
 * as stored when projecting removed nothing from it or its rows.
 */
function windowTables(doc: Y.Doc, schema: Schema) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const pm = yXmlFragmentToProseMirrorRootNode(
    copy.getXmlFragment("default"),
    schema,
  );
  const stored = byId(doc);
  const kept = (el: Y.XmlElement) =>
    children(el).length ===
    children(stored.get(idOf(el)) as Y.XmlElement).length;
  const out: ReturnType<typeof hocus> = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of elements(parent)) {
      if (schema.nodes[child.nodeName]?.spec.tableRole === "table") {
        const rows = elements(child);
        out.push({
          id: idOf(child),
          whole: kept(child) && rows.every(kept),
          rows: rows.map((row) => ({
            id: idOf(row),
            cells: elements(row).map(idOf),
          })),
        });
      }
      visit(child);
    }
  };
  visit(copy.getXmlFragment("default"));
  // The copy's Yjs is the window's document: same tables, rows and cells.
  const pmTables: PMNode[] = [];
  pm.descendants((node) => {
    if (node.type.spec.tableRole === "table") pmTables.push(node);
  });
  expect(pmTables.map((t) => t.children.map((r) => r.childCount))).toEqual(
    out.map((t) => t.rows.map((r) => r.cells.length)),
  );
  return out;
}

function el(
  name: string,
  attrs: Record<string, unknown> = {},
  ...kids: Child[]
) {
  const out = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs))
    out.setAttribute(key, value as string);
  out.insert(0, kids);
  return out;
}

function text(value: string, attributes?: Record<string, unknown>) {
  const out = new Y.XmlText();
  if (value) out.insert(0, value, attributes);
  return out;
}

/** A document whose fragment holds `blocks`. */
function docOf(...blocks: Y.XmlElement[]): Y.Doc {
  const doc = new Y.Doc();
  doc.getXmlFragment("default").insert(0, blocks);
  return doc;
}

const schema = getHeadlessSchema();
const p = (...kids: Child[]) => el("paragraph", {}, ...kids);
const cell = (...kids: Child[]) =>
  el("tableCell", {}, ...(kids.length ? kids : [p()]));
const tr = (...kids: Child[]) => el("tableRow", {}, ...kids);
const table = (...kids: Child[]) => el("table", {}, ...kids);
const title = () => el("heading", { level: 1 }, text("T"));

describe("shownTables", () => {
  it("reads a document's tables as windows show them, shape by shape", () => {
    const shapes: [string, Y.XmlElement[]][] = [
      ["a whole table", [table(tr(cell(), cell()), tr(cell()))]],
      [
        "a cell holding only a listItem",
        [table(tr(cell(), cell(el("listItem", {}, p()))))],
      ],
      ["a paragraph inside a paragraph", [table(tr(cell(p(p()))))]],
      ["a hardBreak in a cell", [table(tr(cell(el("hardBreak")), cell()))]],
      [
        "a heading holding a paragraph",
        [table(tr(cell(el("heading", { level: 2 }, p())), cell()))],
      ],
      ["a table in a top-level paragraph", [p(table(tr(cell())))]],
      [
        "a table in a blockquote with stray text",
        [el("blockquote", {}, text("t"), table(tr(cell())))],
      ],
      ["a table in a blockquote", [el("blockquote", {}, table(tr(cell())))]],
      [
        "an unknown element in a row",
        [table(tr(cell(), el("mystery")), tr(cell()))],
      ],
      [
        "an unknown element between rows",
        [table(tr(cell()), el("mystery"), tr(cell()))],
      ],
      ["an unknown element in a cell", [table(tr(cell(p(), el("mystery"))))]],
      [
        "an unknown mark in a row",
        [table(tr(cell(), text("t", { mystery: true })))],
      ],
      [
        "an unknown hashed mark in a cell",
        [table(tr(cell(p(text("t", { "mystery--abcdefgh": {} })))))],
      ],
      [
        "a known hashed mark",
        [table(tr(cell(p(text("t", { "bold--abcdefgh": {} })))))],
      ],
      [
        "a mark code blocks refuse",
        [table(tr(cell(el("codeBlock", {}, text("t", { bold: {} })))))],
      ],
      ["text in a row", [table(tr(cell(), text("t")))]],
      [
        "empty text in a row and between rows",
        [table(tr(text(""), cell()), text(""), tr(cell()))],
      ],
      ["a row of no cells", [table(tr(), tr(cell()))]],
      ["only rows that drop", [table(tr(p()))]],
      [
        "a table nested in a dropped cell",
        [table(tr(cell(table(tr(cell())), el("listItem", {}, p()))))],
      ],
      [
        "a table nested in a kept cell",
        [table(tr(cell(table(tr(cell(), cell()), tr(cell())))))],
      ],
      ["an element named text", [table(tr(cell(p(el("text")))))]],
      [
        "a cell named tableHeader",
        [table(tr(el("tableHeader", {}, p()), cell()))],
      ],
    ];
    for (const [name, blocks] of shapes) {
      const doc = docOf(title(), ...blocks);
      expect({ name, tables: hocus(doc, schema) }).toEqual({
        name,
        tables: windowTables(doc, schema),
      });
    }
  });

  it("agrees with windows on random documents", () => {
    // The oracle is y-tiptap's first pass only: Hocus deliberately doesn't
    // model the schema repair (its top-level fit, its deletion of `text`
    // elements, which the guard refuses). Seeded, so a failure reproduces.
    let seed = 450;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(items: readonly T[]) =>
      items[Math.floor(random() * items.length)];
    /** What each node usually holds, so most tables fit. */
    const FITS: Record<string, readonly string[]> = {
      table: ["tableRow"],
      tableRow: ["tableCell", "tableCell", "tableHeader"],
      tableCell: [
        "paragraph",
        "paragraph",
        "table",
        "blockquote",
        "bulletList",
      ],
      tableHeader: ["paragraph"],
      blockquote: ["paragraph", "table"],
      bulletList: ["listItem"],
      listItem: ["paragraph"],
      paragraph: ["#text", "hardBreak"],
      heading: ["#text"],
      codeBlock: ["#text"],
    };
    /** Anything, in any place: what a hand-written client could store. */
    const NOISE = [
      "paragraph",
      "heading",
      "blockquote",
      "bulletList",
      "listItem",
      "hardBreak",
      "codeBlock",
      "horizontalRule",
      "table",
      "tableRow",
      "tableCell",
      "tableHeader",
      "mystery",
      "text",
      "#text",
      "#embed",
    ] as const;
    const MARKS = [
      {},
      {},
      { bold: {} },
      { italic: {}, bold: {} },
      { mystery: {} },
      { "bold--abcdefgh": {} },
      { inlineCode: {} },
    ];
    const child = (parent: string, depth: number): Child => {
      const fits = FITS[parent];
      const name = fits && random() < 0.9 ? pick(fits) : pick(NOISE);
      if (name === "#text")
        return text(random() < 0.15 ? "" : "t", pick(MARKS));
      if (name === "#embed") {
        const embed = new Y.XmlText();
        embed.insertEmbed(0, { x: 1 });
        return embed;
      }
      return node(name, depth + 1);
    };
    const node = (name: string, depth: number): Y.XmlElement => {
      const count = depth >= 6 ? 0 : Math.floor(random() * 4);
      const kids = Array.from({ length: count }, () => child(name, depth));
      return el(name, name === "heading" ? { level: 2 } : {}, ...kids);
    };
    let compared = 0;
    let partial = 0;
    for (let i = 0; i < 1500; i += 1) {
      const blocks = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
        node(pick(["table", "table", "blockquote", "paragraph"] as const), 0),
      );
      const doc = docOf(title(), ...blocks);
      const window = windowTables(doc, schema);
      expect({ i, tables: hocus(doc, schema) }).toEqual({ i, tables: window });
      compared += window.length;
      partial += window.filter((t) => !t.whole).length;
    }
    // Enough shown tables, whole and not, to mean something.
    expect(compared).toBeGreaterThan(1000);
    expect(partial).toBeGreaterThan(200);
  });

  it("drops what ProseMirror can't compute attributes for, as windows do", () => {
    // No node or mark in the editor's schema has a required or validated
    // attribute today; y-tiptap drops an element or text that lacks one.
    const strict = new Schema({
      nodes: {
        doc: { content: "block+" },
        text: { group: "inline" },
        paragraph: { group: "block", content: "inline*" },
        table: { group: "block", content: "tableRow+", tableRole: "table" },
        tableRow: { content: "tableCell*", tableRole: "row" },
        tableCell: {
          content: "block+",
          tableRole: "cell",
          attrs: { id: {}, span: { default: 1, validate: "number" } },
        },
      },
      marks: { tag: { attrs: { value: {} } } },
    });
    const sCell = (attrs: Record<string, unknown>, ...kids: Child[]) =>
      el("tableCell", attrs, ...(kids.length ? kids : [p()]));
    const doc = docOf(
      table(
        tr(sCell({ id: "a" }), sCell({}), sCell({ id: "c", span: "x" })),
        tr(sCell({ id: "d" }, p(text("t", { tag: {} })))),
        tr(sCell({ id: "e" }, p(text("t", { tag: { value: 1 } })))),
        tr(sCell({ id: "f" }, text("t", { tag: {} }))),
      ),
    );
    const shown = hocus(doc, strict);
    expect(shown).toEqual(windowTables(doc, strict));
    expect(shown[0].rows.map((r) => r.cells.length)).toEqual([1, 1, 1, 0]);
    expect(shown[0].whole).toBe(false);
  });
});

describe("holdsTable", () => {
  it("finds a table at any depth, reading no text", () => {
    expect(
      holdsTable(docOf(title(), p(text("t"))).getXmlFragment("default")),
    ).toBe(false);
    expect(holdsTable(new Y.Doc().getXmlFragment("default"))).toBe(false);
    const deep = docOf(
      title(),
      el("blockquote", {}, el("blockquote", {}, table())),
    );
    expect(holdsTable(deep.getXmlFragment("default"))).toBe(true);
  });
});
