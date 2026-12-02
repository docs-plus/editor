/**
 * Bounds the spans of tables that arrive outside parsing (#397;
 * `lib/table-span.ts`, `span-safe-cells.ts` for paste and import): a
 * document that already holds a huge span, a collaborator's raw Yjs
 * write, a device copy or `setContent`. Its `appendTransaction` runs
 * before the table plugin's (higher priority), so prosemirror-tables never
 * maps, or fills out, a table wider or larger than `boundTableSpans`
 * allows, and the table view never draws its columns.
 *
 * A clamp of a change that came from Yjs is tagged as one too: it rides
 * the same dispatch, which y-tiptap makes inside its mutex, so it is shown
 * here without writing to Yjs and passes `WriteGate` in a read-only
 * window. A writable window writes the clamped value with its next edit.
 */
import { Extension } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import { boundTableSpans } from "@/lib/table-span";

/**
 * Calls `visit` for every node in `cur` that isn't shared with `old`,
 * skipping the children of any node it returns false for. Unchanged
 * blocks are the same objects (ProseMirror and y-tiptap reuse them), so a
 * keystroke costs one identity check per top-level block. After
 * prosemirror-tables' `changedDescendants`.
 */
function changedDescendants(
  old: PMNode,
  cur: PMNode,
  offset: number,
  visit: (node: PMNode, pos: number) => boolean,
): void {
  const oldSize = old.childCount;
  let j = 0;
  outer: for (let i = 0; i < cur.childCount; i += 1) {
    const child = cur.child(i);
    for (let scan = j, end = Math.min(oldSize, i + 3); scan < end; scan += 1) {
      if (old.child(scan) === child) {
        j = scan + 1;
        offset += child.nodeSize;
        continue outer;
      }
    }
    if (visit(child, offset)) {
      if (j < oldSize && old.child(j).sameMarkup(child))
        changedDescendants(old.child(j), child, offset + 1, visit);
      else child.nodesBetween(0, child.content.size, visit, offset + 1);
    }
    offset += child.nodeSize;
  }
}

/**
 * Sets bounded spans (`boundTableSpans`) on every cell of `table`, at
 * `pos` in `tr`'s document, that holds others. A table without any span
 * (most) costs one look at each cell.
 */
function boundTable(table: PMNode, pos: number, tr: () => Transaction) {
  const rows = table.children.map((row) => row.children);
  const spanned = rows.some((row) =>
    row.some((cell) => cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1),
  );
  if (!spanned) return;
  const bounded = boundTableSpans(
    rows.map((row) => row.map((cell) => cell.attrs)),
  );
  let cellPos = pos + 1;
  for (const [r, row] of rows.entries()) {
    cellPos += 1;
    for (const [i, cell] of row.entries()) {
      const { colspan, rowspan } = bounded[r][i];
      if (cell.attrs.colspan !== colspan || cell.attrs.rowspan !== rowspan)
        // Same size, so later positions stay valid.
        tr().setNodeMarkup(cellPos, undefined, {
          ...cell.attrs,
          colspan,
          rowspan,
        });
      cellPos += cell.nodeSize;
    }
    cellPos += 1;
  }
}

/**
 * The transaction that bounds the spans of every changed table in
 * `newState`, or null when all are in range.
 */
function clampChangedSpans(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;
  let clamp: Transaction | null = null;
  const tr = () => {
    clamp ??= newState.tr;
    return clamp;
  };
  changedDescendants(oldState.doc, newState.doc, 0, (node, pos) => {
    // Text blocks and leaves hold no tables.
    if (node.isTextblock || node.isLeaf) return false;
    if (node.type.spec.tableRole === "table") boundTable(node, pos, tr);
    // A cell may hold a nested table.
    return true;
  });
  if (!clamp) return null;
  const result = clamp as Transaction;
  // From Yjs: shown here without writing back and kept out of undo. After
  // a local change, the clamp joins that change's undo step.
  if (transactions.some(isChangeOrigin))
    result
      .setMeta(ySyncPluginKey, { isChangeOrigin: true })
      .setMeta("addToHistory", false);
  return result;
}

const tableSpanGuardKey = new PluginKey("tableSpanGuard");

/** Bounds every changed table's spans before any table plugin maps them. */
export const TableSpanGuard = Extension.create({
  name: "tableSpanGuard",
  // Above the table extension's 100: its `tableEditing` plugin maps every
  // changed table in its own `appendTransaction`.
  priority: 150,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: tableSpanGuardKey,
        appendTransaction: clampChangedSpans,
      }),
    ];
  },
});
