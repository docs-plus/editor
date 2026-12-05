/**
 * Bounds the spans of tables that arrive outside parsing (#397;
 * `lib/table-span.ts`, `span-safe-cells.ts` for paste and import): a
 * document that already holds a huge span, a collaborator's raw Yjs
 * write, a device copy or `setContent`. Its `appendTransaction` runs
 * before the table plugin's (higher priority), so prosemirror-tables never
 * maps, or fills out, a table wider or larger than `boundTableSpans`
 * allows, and the table view never draws its columns. Its budget covers
 * the whole document (`fixChangedTables`), so many tables, or tables
 * nested in each other, can't add up past it.
 *
 * In a writable window it also fills out short rows the way
 * prosemirror-tables would, in the same single step (#415, `fillTable`),
 * so its table plugin finds nothing left to fix: that plugin's step per
 * short row, on every remote change, took 14 s at 14,000 rows.
 *
 * A fix of a change that came from Yjs is tagged as one too: it rides
 * the same dispatch, which y-tiptap makes inside its mutex, so it is shown
 * here without writing to Yjs and passes `WriteGate` in a read-only
 * window. A writable window writes the bounded spans with its next edit,
 * but never the fill (#423, `held-fill.ts`): at 14,000 short rows that
 * write passed the size cap, and two windows whose first edits crossed
 * both wrote it, doubling the cells. Only a row the user edits is written
 * filled. Hocus fills a table that is ragged when the document loads,
 * before any window sees it (`lib/table-fill-load.ts`), so a window only
 * meets a table made ragged since, or one too large to fill there.
 */
import { Extension } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Selection,
  type Transaction,
} from "@tiptap/pm/state";
import { Mapping, StepMap } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import { fillTable } from "@/lib/table-fill";
import {
  boundTableSpans,
  type CellSpans,
  type SpanBudget,
  spanBudget,
  spanCost,
  spend,
} from "@/lib/table-span";

import { holdFill, keepHeldFillsOut } from "./held-fill";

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

/**
 * A node with its changed tables fixed, and where cells went in: pairs of
 * a position, from the node's start and as the node was before, and the
 * size added there.
 */
type Fixed = { node: PMNode; added: readonly number[] };

const UNCHANGED: readonly number[] = [];

/**
 * `node` with each child through `fix` (`node` itself when none changed),
 * adding each child's insertions to `added`, offset by where the child
 * starts. `start` is where `node`'s content starts: 1, or 0 for the doc.
 */
function fixChildren(
  node: PMNode,
  start: number,
  added: number[],
  fix: (child: PMNode, index: number) => Fixed,
): PMNode {
  let children: PMNode[] | null = null;
  node.forEach((child, offset, i) => {
    const next = fix(child, i);
    for (let k = 0; k < next.added.length; k += 2)
      added.push(start + offset + next.added[k], next.added[k + 1]);
    if (next.node === child) return;
    children ??= node.children.slice();
    children[i] = next.node;
  });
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

const isTable = (node: PMNode) => node.type.spec.tableRole === "table";

/**
 * A table's last fix: the budget it met, whether it was filled, what it
 * left and the result.
 */
type LastFix = {
  met: SpanBudget;
  fill: boolean;
  left: SpanBudget;
  fixed: Fixed;
};

/**
 * Each raw table's last fix. y-tiptap hands back a table the guard
 * narrowed or filled, as Yjs holds it, on every remote change (it isn't
 * written to Yjs from a remote change or a read-only window). Building it
 * again made a new node each time, whose map prosemirror-tables rebuilt:
 * quadratic in rows once a rowspan is open (`findWidth`), 2 s per remote
 * keystroke for one cell of colspan 999 and rowspan 19,500. The same raw
 * table meeting the same budget is fixed the same way (`boundTableSpans`
 * and `fillTable` are pure functions of both), so it gets the same node
 * back, whose map prosemirror-tables has cached, and leaves the budget as
 * it did.
 */
const lastFixes = new WeakMap<PMNode, LastFix>();

const sameBudget = (a: SpanBudget, b: SpanBudget) =>
  a.fill === b.fill && a.map === b.map;

/**
 * One pass: the nodes that changed, the budget their tables share,
 * whether to fill them out, and whether the change came from Yjs
 * (`remote`: its fills are then held out of Yjs), with whether one was
 * (`held`).
 */
type Pass = {
  changed: ReadonlySet<PMNode>;
  budget: SpanBudget;
  fill: boolean;
  remote: boolean;
  held: boolean;
};

/**
 * `table` filled out (`fillTable`) when the pass fills, with where cells
 * went in, from the table's start, added to `inner` (the nested tables').
 * Their places come from `raw`, the table as it was before this pass:
 * bounding keeps every size, so `raw`'s rows start where they did.
 */
function filled(
  table: PMNode,
  raw: PMNode,
  inner: number[],
  pass: Pass,
): Fixed {
  const fill = pass.fill ? fillTable(table) : null;
  if (!fill) return { node: table, added: inner.length ? inner : UNCHANGED };
  if (pass.remote) {
    holdFill(fill.table, table);
    pass.held = true;
  }
  const { added } = fill;
  let row = 0;
  let offset = 1;
  for (let k = 0; k < added.length; k += 3) {
    for (; row < added[k]; row += 1) offset += raw.child(row).nodeSize;
    const at = added[k + 1] ? offset + 1 : offset + raw.child(row).nodeSize - 1;
    inner.push(at, added[k + 2]);
  }
  return { node: fill.table, added: inner };
}

/**
 * `node` with every changed table in it bounded (`boundTableSpans`,
 * spending `budget`) in document order, a table before the ones nested in
 * its cells, then filled out the way prosemirror-tables would
 * (`fillTable`), inner tables first; `node` itself when all are in range
 * and whole. Builds each changed node once, so it costs the size of the
 * changed tables, however many cells narrow or rows fill: one
 * `setNodeMarkup` per cell rebuilt the table's rows each time, which took
 * 9 s on a stored table of 10,000 narrowed rows, and prosemirror-tables'
 * step per short row 14 s on 14,000 ragged rows.
 */
function fixChanged(node: PMNode, pass: Pass): Fixed {
  const { changed, budget } = pass;
  if (!changed.has(node)) return { node, added: UNCHANGED };
  if (!isTable(node)) {
    const added: number[] = [];
    const next = fixChildren(node, 1, added, (child) =>
      fixChanged(child, pass),
    );
    return { node: next, added: added.length ? added : UNCHANGED };
  }
  const last = lastFixes.get(node);
  if (last && last.fill === pass.fill && sameBudget(last.met, budget)) {
    Object.assign(budget, last.left);
    return last.fixed;
  }
  const met = { ...budget };
  const fixed = fixTable(node, pass);
  lastFixes.set(node, { met, fill: pass.fill, left: { ...budget }, fixed });
  return fixed;
}

/** `table` bounded, then its cells fixed, then filled out. */
function fixTable(table: PMNode, pass: Pass): Fixed {
  const bounded = hasSpans(table)
    ? boundTableSpans(cellSpans(table), pass.budget)
    : null;
  const added: number[] = [];
  const next = fixChildren(table, 1, added, (row, r) => {
    if (!bounded && !pass.changed.has(row))
      return { node: row, added: UNCHANGED };
    const inRow: number[] = [];
    const cells = fixChildren(row, 1, inRow, (cell, i) => {
      const inner = fixChanged(cell, pass);
      return {
        node: bounded ? withSpans(inner.node, bounded[r][i]) : inner.node,
        added: inner.added,
      };
    });
    return { node: cells, added: inRow };
  });
  return filled(next, table, added, pass);
}

/**
 * The position map of cells going in at `added` (position and size pairs,
 * as `Fixed` lists them), in position order: a nested table's are listed
 * before the cells of the rows around it.
 */
function insertions(added: readonly number[]): Mapping {
  const pairs: [number, number][] = [];
  for (let k = 0; k < added.length; k += 2)
    pairs.push([added[k], added[k + 1]]);
  pairs.sort((a, b) => a[0] - b[0]);
  return new Mapping([
    new StepMap(pairs.flatMap(([at, size]) => [at, 0, size])),
  ]);
}

/** Where `parent`'s child `index` starts, relative to `parent`'s content. */
function childOffset(parent: PMNode, index: number): number {
  let offset = 0;
  for (let i = 0; i < index; i += 1) offset += parent.child(i).nodeSize;
  return offset;
}

/**
 * `oldState`'s selection, moved with the deepest node around it that is
 * still the same object in `doc`, when this pass rebuilt the top-level
 * block that holds it (`doc` holds another node there than `raw`);
 * otherwise null. y-tiptap restores a remote change's selection through its
 * own copy of the document, which holds the table as Yjs does, short rows
 * and raw spans, so a caret in a cell filled in here lost its place on
 * every collaborator keystroke. A remote edit elsewhere in the same table
 * makes a new table node, but the caret's own row comes back as the same
 * object (the fill caches rows), so the caret moves with its row.
 *
 * The depth comes from `$from`/`$to`, which for a CellSelection are its
 * first range (one cell): a cell selection is shifted by the offset of
 * the deepest unchanged node around that cell. Across rows that keeps it
 * exactly; with an edit inside the selected rectangle it maps to a text
 * range over the same cells (`main` collapsed it to a caret elsewhere).
 */
function keptInPlace(
  oldState: EditorState,
  doc: PMNode,
  raw: PMNode,
): Selection | null {
  const { $from, $to } = oldState.selection;
  const depth = $from.sharedDepth($to.pos);
  if (depth === 0) return null;
  const block = $from.node(1);
  let top = -1;
  for (let i = 0; i < doc.childCount && top < 0; i += 1)
    if (doc.child(i) === block) top = i;
  // A changed block is a new node: look in the same place. Only a node
  // found by identity below decides, so a wrong guess just finds none.
  if (top < 0 && $from.index(0) < doc.childCount) top = $from.index(0);
  if (top < 0 || doc.child(top) === raw.child(top)) return null;

  let node = doc.child(top);
  let before = childOffset(doc, top);
  let shift: number | null = null;
  for (let d = 1; ; d += 1) {
    if (node === $from.node(d)) shift = before - $from.before(d);
    if (d === depth) break;
    const index = $from.index(d);
    if (index >= node.childCount) break;
    before += 1 + childOffset(node, index);
    node = node.child(index);
  }
  return shift === null
    ? null
    : oldState.selection.map(doc, StepMap.offset(shift));
}

/** y-tiptap's undo and redo restore the selection the undone edit had. */
const isYjsUndoRedo = (tr: Transaction): boolean =>
  !!tr.getMeta(ySyncPluginKey)?.isUndoRedoOperation;

/**
 * The transaction that bounds the spans of every changed table in
 * `newState`, nested ones too, and fills out each one prosemirror-tables
 * would, or null when all are in range and whole. They share one budget
 * with the whole document: the tables left alone are charged first, then
 * the changed ones spend the rest in document order. A table within its
 * allowance (`spanAllowance`, every honest one) spends nothing of it, so
 * only tables past theirs depend on that order. A table without any span
 * (most) costs one look at each cell, and a whole one a look at its
 * cached map, which prosemirror-tables reads next anyway.
 *
 * One replace step over the changed top-level blocks. The selection and
 * stored marks are mapped through the bound (which keeps every size) and
 * the fill (cells at a row's start or end) as if each had its own step.
 */
function fixChangedTables(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
  fill: boolean,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;
  const changed = new Set<PMNode>([newState.doc]);
  let tables = false;
  let spanned = false;
  changedDescendants(oldState.doc, newState.doc, 0, (node) => {
    // Text blocks and leaves hold no tables.
    if (node.isTextblock || node.isLeaf) return false;
    changed.add(node);
    if (isTable(node)) {
      tables = true;
      spanned ||= hasSpans(node);
    }
    // A cell may hold a nested table.
    return true;
  });
  if (!tables) return null;

  const budget = spanBudget();
  if (spanned) chargeUnchanged(newState.doc, changed, budget);
  const before = newState.doc;
  const added: number[] = [];
  const fromYjs = transactions.some(isChangeOrigin);
  const pass = { changed, budget, fill, remote: fromYjs, held: false };
  const doc = fixChildren(before, 0, added, (child) => fixChanged(child, pass));
  if (doc === before) return null;
  if (pass.held) {
    const binding = ySyncPluginKey.getState(newState)?.binding;
    if (binding) keepHeldFillsOut(binding);
  }

  let from = -1;
  let to = 0;
  let first = 0;
  let last = 0;
  let pos = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const size = before.child(i).nodeSize;
    if (doc.child(i) !== before.child(i)) {
      if (from < 0) {
        from = pos;
        first = i;
      }
      to = pos + size;
      last = i;
    }
    pos += size;
  }
  const content = Fragment.fromArray(doc.children.slice(first, last + 1));
  const result = newState.tr.replaceWith(from, to, content);
  result.setSelection(
    (fromYjs &&
      !transactions.some(isYjsUndoRedo) &&
      keptInPlace(oldState, result.doc, before)) ||
      newState.selection.map(result.doc, insertions(added)),
  );
  if (newState.storedMarks) result.setStoredMarks(newState.storedMarks);
  // From Yjs: shown here without writing back and kept out of undo. After
  // a local change, the fix joins that change's undo step.
  if (fromYjs)
    result
      .setMeta(ySyncPluginKey, { isChangeOrigin: true })
      .setMeta("addToHistory", false);
  return result;
}

const tableSpanGuardKey = new PluginKey("tableSpanGuard");

export interface TableSpanGuardOptions {
  /**
   * Whether this window may change the document, as `WriteGate` reads it.
   * A read-only window shows a short row short: prosemirror-tables' fill
   * is a local change, which `WriteGate` drops there.
   */
  canWrite: () => boolean;
}

/**
 * Bounds every changed table's spans, and fills out the short rows of each
 * when writable, before any table plugin maps them.
 */
export const TableSpanGuard = Extension.create<TableSpanGuardOptions>({
  name: "tableSpanGuard",
  // Above the table extension's 100: its `tableEditing` plugin maps every
  // changed table in its own `appendTransaction`.
  priority: 150,

  addOptions() {
    return { canWrite: () => true };
  },

  addProseMirrorPlugins() {
    const { canWrite } = this.options;
    return [
      new Plugin({
        key: tableSpanGuardKey,
        appendTransaction: (transactions, oldState, newState) =>
          fixChangedTables(transactions, oldState, newState, canWrite()),
      }),
    ];
  },
});
