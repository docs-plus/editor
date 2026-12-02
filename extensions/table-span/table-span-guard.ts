/**
 * Clamps cells whose spans arrive outside parsing (#397;
 * `lib/table-span.ts`, `span-safe-cells.ts` for paste and import): a
 * document that already holds a huge span, a collaborator's raw Yjs
 * write, a device copy or `setContent`. Its `appendTransaction` runs
 * before the table plugin's (higher priority), so prosemirror-tables never
 * maps an unclamped table and the table view never draws its columns.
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

import {
  MAX_TABLE_COLSPAN,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
} from "@/lib/table-span";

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

const isCell = (node: PMNode) => {
  const role = node.type.spec.tableRole;
  return role === "cell" || role === "header_cell";
};

/**
 * The transaction that clamps every changed cell's spans in `newState`,
 * or null when none is out of range.
 */
function clampChangedSpans(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;
  let tr: Transaction | null = null;
  changedDescendants(oldState.doc, newState.doc, 0, (node, pos) => {
    // Text blocks and leaves hold no tables.
    if (node.isTextblock || node.isLeaf) return false;
    if (!isCell(node)) return true;
    const colspan = normalizeSpan(node.attrs.colspan, MAX_TABLE_COLSPAN);
    const rowspan = normalizeSpan(node.attrs.rowspan, MAX_TABLE_ROWSPAN);
    if (colspan !== node.attrs.colspan || rowspan !== node.attrs.rowspan) {
      // Same size, so later positions stay valid.
      tr ??= newState.tr;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, colspan, rowspan });
    }
    // A cell may hold a nested table.
    return true;
  });
  if (!tr) return null;
  const clamp = tr as Transaction;
  clamp.setMeta("addToHistory", false);
  if (transactions.some(isChangeOrigin))
    clamp.setMeta(ySyncPluginKey, { isChangeOrigin: true });
  return clamp;
}

const tableSpanGuardKey = new PluginKey("tableSpanGuard");

/** Clamps out-of-range cell spans before any table plugin maps them. */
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
