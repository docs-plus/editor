/**
 * The app's editor on a Y.Doc, and builders for the documents of the
 * table-fill tests (`tests/unit/extensions/table-fill*.test.ts`).
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { TableSpanGuard } from "@/extensions/table-span";
import { TABLE_FILL_CLIENT_MAX_BYTES } from "@/lib/table-fill";

export const text = (value: string): JSONContent => ({
  type: "text",
  text: value,
});

export const paragraph = (value = ""): JSONContent => ({
  type: "paragraph",
  content: value ? [text(value)] : undefined,
});

export type CellSpec = {
  text?: string;
  colspan?: number;
  rowspan?: number;
  colwidth?: number[];
  header?: boolean;
  /** Blocks in place of the cell's paragraph. */
  content?: JSONContent[];
};

export const cell = (spec: CellSpec | string = {}): JSONContent => {
  const {
    text: value = "",
    header,
    content,
    ...attrs
  } = typeof spec === "string" ? { text: spec } : spec;
  return {
    type: header ? "tableHeader" : "tableCell",
    attrs,
    content: content ?? [paragraph(value)],
  };
};

export const table = (...rows: (CellSpec | string)[][]): JSONContent => ({
  type: "table",
  content: rows.map((row) => ({ type: "tableRow", content: row.map(cell) })),
});

export const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    ...blocks,
  ],
});

/** Two cells above `rows` one-cell rows: every row but the first is short. */
export const ragged = (rows: number) =>
  table(["a", "b"], ...Array.from({ length: rows }, (_, i) => [`r${i}`]));

/**
 * The app's extensions on `ydoc`, with `TableSpanGuard`'s fill limit at
 * `maxFillBytes` (tests pass a small one, to Hocus's fill too).
 */
export const extensionsFor = (
  ydoc: Y.Doc,
  canWrite: () => boolean = () => true,
  awareness = new Awareness(ydoc),
  maxFillBytes = TABLE_FILL_CLIENT_MAX_BYTES,
) =>
  buildDocumentEditorExtensions({
    documentId: "table-fill",
    ydoc,
    awareness,
    getProvider: () => null,
    canWrite,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
  }).map((extension) =>
    extension.name === "tableSpanGuard"
      ? TableSpanGuard.configure({ canWrite, maxFillBytes })
      : extension,
  );

let cachedSchema: Schema | undefined;
export const schema = () => {
  cachedSchema ??= getSchema(extensionsFor(new Y.Doc()));
  return cachedSchema;
};

export const seeded = (content: JSONContent) =>
  prosemirrorJSONToYDoc(schema(), content, "default");

export function firstTable(doc: PMNode): PMNode {
  let found: PMNode | undefined;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === "table") found = node;
    return !found;
  });
  if (!found) throw new Error("no table");
  return found;
}

/** A small deterministic random source: `pick(n)` is in [0, n). */
export function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s % n;
  };
}
