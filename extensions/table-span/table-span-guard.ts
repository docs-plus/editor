/**
 * Bounds the spans of tables that arrive outside parsing (#397;
 * `lib/table-span.ts`, `span-safe-cells.ts` for paste and import): a
 * document that already holds a huge span, a collaborator's raw Yjs
 * write, a device copy or `setContent`. Its `appendTransaction` runs
 * before the table plugin's (higher priority), so prosemirror-tables never
 * maps, or fills out, a table wider or larger than `boundTableSpans`
 * allows, and the table view never draws its columns. Its budget covers
 * the whole document (`clampChangedSpans`), so many tables, or tables
 * nested in each other, can't add up past it.
 *
 * A clamp of a change that came from Yjs is tagged as one too: it rides
 * the same dispatch, which y-tiptap makes inside its mutex, so it is shown
 * here without writing to Yjs and passes `WriteGate` in a read-only
 * window. A writable window writes the clamped value with its next edit.
 */
import { Extension } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import {
  boundTableSpans,
  type CellSpans,
  type SpanBudget,
  spanBudget,
  spanCost,
  spend,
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

const cellSpans = (table: PMNode) =>
  table.children.map((row) => row.children.map((cell) => cell.attrs));

/** Whether any cell of `table` holds a span: one look at each cell. */
const hasSpans = (table: PMNode) =>
  table.children.some((row) =>
    row.children.some(
      (cell) => cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1,
    ),
  );

const NOTHING: SpanBudget = { fill: 0, map: 0 };

/** What the tables in each node (itself included) spend as they stand. */
const costs = new WeakMap<PMNode, SpanBudget>();

/**
 * What the tables in `node` spend of a budget (`spanCost`), cached by
 * node: an unchanged node is the same object in the next state.
 */
function costIn(node: PMNode): SpanBudget {
  if (node.isTextblock || node.isLeaf) return NOTHING;
  let cost = costs.get(node);
  if (cost) return cost;
  cost =
    node.type.spec.tableRole === "table" && hasSpans(node)
      ? spanCost(cellSpans(node))
      : { fill: 0, map: 0 };
  for (const child of node.children) {
    const inner = costIn(child);
    cost.fill += inner.fill;
    cost.map += inner.map;
  }
  costs.set(node, cost);
  return cost;
}

/**
 * Charges `budget` with every table in `node` that isn't in `changed`: the
 * tables an earlier pass bounded. Without it a later pass would bound a
 * table again from a fresh budget, and y-tiptap hands back every table
 * the guard bounded, as Yjs holds it, on each remote change, while the
 * tables it left alone stay the same objects: each change would widen one
 * more table.
 */
function chargeUnchanged(
  node: PMNode,
  changed: ReadonlySet<PMNode>,
  budget: SpanBudget,
) {
  if (!changed.has(node)) spend(budget, costIn(node));
  else
    for (const child of node.children)
      if (!child.isTextblock && !child.isLeaf)
        chargeUnchanged(child, changed, budget);
}

/** `node` with each child through `map`, or `node` itself when none changed. */
function mapChildren(
  node: PMNode,
  map: (child: PMNode, index: number) => PMNode,
): PMNode {
  let children: PMNode[] | null = null;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    const next = map(child, i);
    if (next === child) continue;
    children ??= node.children.slice();
    children[i] = next;
  }
  return children ? node.copy(Fragment.fromArray(children)) : node;
}

const withSpans = (cell: PMNode, { colspan, rowspan }: CellSpans) =>
  cell.attrs.colspan === colspan && cell.attrs.rowspan === rowspan
    ? cell
    : cell.type.create(
        { ...cell.attrs, colspan, rowspan },
        cell.content,
        cell.marks,
      );

const isSpannedTable = (node: PMNode) =>
  node.type.spec.tableRole === "table" && hasSpans(node);

/** A table's last bound: the budget it met, what it left and the result. */
type LastBound = { met: SpanBudget; left: SpanBudget; table: PMNode };

/**
 * Each raw table's last bound. y-tiptap hands back a table the guard
 * narrowed, as Yjs holds it, on every remote change (it isn't written to
 * Yjs from a remote change or a read-only window). Building it bounded
 * again made a new node each time, whose map prosemirror-tables rebuilt:
 * quadratic in rows once a rowspan is open (`findWidth`), 2 s per remote
 * keystroke for one cell of colspan 999 and rowspan 19,500. The same raw
 * table meeting the same budget is bounded the same way (`boundTableSpans`
 * is a pure function of both), so it gets the same node back, whose map
 * prosemirror-tables has cached, and leaves the budget as it did.
 */
const lastBounds = new WeakMap<PMNode, LastBound>();

const sameBudget = (a: SpanBudget, b: SpanBudget) =>
  a.fill === b.fill && a.map === b.map;

/**
 * `node` with every changed table in it bounded (`boundTableSpans`,
 * spending `budget`) in document order, a table before the ones nested in
 * its cells; `node` itself when all are in range. Builds each changed
 * node once, so it costs the size of the changed tables, however many
 * cells narrow: one `setNodeMarkup` per cell rebuilt the table's rows
 * each time, which took 9 s on a stored table of 10,000 narrowed rows.
 */
function boundChanged(
  node: PMNode,
  changed: ReadonlySet<PMNode>,
  budget: SpanBudget,
): PMNode {
  if (!changed.has(node)) return node;
  if (!isSpannedTable(node))
    return mapChildren(node, (child) => boundChanged(child, changed, budget));
  const last = lastBounds.get(node);
  if (last && sameBudget(last.met, budget)) {
    Object.assign(budget, last.left);
    return last.table;
  }
  const met = { ...budget };
  const bounded = boundTableSpans(cellSpans(node), budget);
  const table = mapChildren(node, (row, r) =>
    mapChildren(row, (cell, i) =>
      withSpans(boundChanged(cell, changed, budget), bounded[r][i]),
    ),
  );
  lastBounds.set(node, { met, left: { ...budget }, table });
  return table;
}

/**
 * The transaction that bounds the spans of every changed table in
 * `newState`, nested ones too, or null when all are in range. They share
 * one budget with the whole document: the tables left alone are charged
 * first, then the changed ones spend the rest in document order. A table
 * within its allowance (`spanAllowance`, every honest one) spends nothing
 * of it, so only tables past theirs depend on that order. A table without
 * any span (most) costs one look at each cell.
 *
 * One replace step over the changed top-level blocks. Bounding changes
 * attributes only, so every node keeps its size and the selection is set
 * back where it was.
 */
function clampChangedSpans(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;
  const changed = new Set<PMNode>([newState.doc]);
  let spanned = false;
  changedDescendants(oldState.doc, newState.doc, 0, (node) => {
    // Text blocks and leaves hold no tables.
    if (node.isTextblock || node.isLeaf) return false;
    changed.add(node);
    spanned ||= isSpannedTable(node);
    // A cell may hold a nested table.
    return true;
  });
  if (!spanned) return null;

  const budget = spanBudget();
  chargeUnchanged(newState.doc, changed, budget);
  const before = newState.doc;
  const doc = boundChanged(before, changed, budget);
  if (doc === before) return null;

  let from = -1;
  let to = 0;
  let pos = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const size = doc.child(i).nodeSize;
    if (doc.child(i) !== before.child(i)) {
      if (from < 0) from = pos;
      to = pos + size;
    }
    pos += size;
  }
  const result = newState.tr.replaceWith(from, to, doc.content.cut(from, to));
  // Sizes are unchanged, so every position still points where it did.
  result.setSelection(newState.selection.map(result.doc, new Mapping()));
  if (newState.storedMarks) result.setStoredMarks(newState.storedMarks);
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
