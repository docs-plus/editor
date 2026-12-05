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
 * In a writable window, a local edit in a short table (or the caret
 * placed in one) also fills out its short rows the way prosemirror-tables
 * would, in the same single step (#415, `fillTable`), so its table plugin
 * finds nothing left to fix: that plugin's step per short row took 14 s
 * at 14,000 rows. The fill rides that local change to Yjs at once. A
 * change from Yjs is never filled here (#423): y-tiptap applies it inside
 * its mutex, so a fill would only be shown, and a window showing cells
 * Yjs lacks maps positions past them wrong (carets, undo) and wrote the
 * fill with its next edit, which two windows did at once.
 *
 * A table whose fill is large (`isLargeFill`, past `maxFillBytes`) is
 * never filled here: its fill, over 1 MB at 14,000 short rows, took the
 * document past the size cap. It shows as stored, its layout locked:
 * local changes to its rows and cells are refused (`keepsLockedShapes`),
 * and the table commands and prosemirror-tables leave it alone
 * (`table-lock.ts`). Hocus fills it when the document next loads
 * (`lib/table-fill-load.ts`).
 *
 * A fix of a change that came from Yjs (spans bounded) is tagged as one
 * too: it passes `WriteGate` in a read-only window and keeps every size.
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
import {
  AttrStep,
  Mapping,
  ReplaceAroundStep,
  ReplaceStep,
  StepMap,
} from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import {
  fillSize,
  fillTable,
  isLargeFill,
  isRagged,
  TABLE_FILL_CLIENT_MAX_BYTES,
} from "@/lib/table-fill";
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
export function changedDescendants(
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
 * A table's last fix: the budget it met, the fill limit it was filled
 * under (`Pass.fill`), what it left and the result.
 */
type LastFix = {
  met: SpanBudget;
  fill: number;
  left: SpanBudget;
  fixed: Fixed;
};

/**
 * Each raw table's last fix. y-tiptap hands back a table the guard
 * narrowed, as Yjs holds it, on every remote change (it isn't written to
 * Yjs from a remote change or a read-only window). Building it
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
 * One pass: the nodes that changed, the budget their tables share and the
 * largest fill (`fillBytes`) to write; -1 fills nothing.
 */
type Pass = {
  changed: ReadonlySet<PMNode>;
  budget: SpanBudget;
  fill: number;
};

/**
 * `table` filled out (`fillTable`) when the pass fills one of its size,
 * with where cells went in, from the table's start, added to `inner` (the
 * nested tables'). Their places come from `raw`, the table as it was
 * before this pass: bounding keeps every size, so `raw`'s rows start
 * where they did.
 */
function filled(
  table: PMNode,
  raw: PMNode,
  inner: number[],
  pass: Pass,
): Fixed {
  const fill =
    pass.fill >= 0 && fillSize(table) && !isLargeFill(table, pass.fill)
      ? fillTable(table)
      : null;
  if (!fill) return { node: table, added: inner.length ? inner : UNCHANGED };
  const { added } = fill;
  let row = 0;
  let offset = 1;
  for (let k = 0; k < added.length; k += 2) {
    for (; row < added[k]; row += 1) offset += raw.child(row).nodeSize;
    inner.push(offset + raw.child(row).nodeSize - 1, added[k + 1]);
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

/** Whether `tr` comes from Yjs, or was appended to a change that did. */
export const fromYjs = (tr: Transaction): boolean =>
  isChangeOrigin(tr) || isChangeOrigin(tr.getMeta("appendedTransaction") ?? tr);

/**
 * Adds to `changed` the path from the document down to each table around
 * `selection` that has a fill of at most `fill` bytes, and says whether
 * there was one. A caret placed in a stored short table fills it (in a
 * step of its own, kept out of undo), so the table commands and
 * prosemirror-tables find it whole.
 */
function selectionTables(
  selection: Selection,
  fill: number,
  changed: Set<PMNode>,
): boolean {
  let found = false;
  for (const $pos of [selection.$from, selection.$to]) {
    let depth = -1;
    for (let d = $pos.depth; d > 0 && depth < 0; d -= 1) {
      const node = $pos.node(d);
      if (isTable(node) && fillSize(node) && !isLargeFill(node, fill))
        depth = d;
    }
    for (let d = 1; d <= depth; d += 1) changed.add($pos.node(d));
    found ||= depth > 0;
  }
  return found;
}

/**
 * The transaction that bounds the spans of every changed table in
 * `newState`, nested ones too, and, after a local change, fills out each
 * changed one, and each around the selection, whose fill is at most
 * `fill` bytes (-1: none), or null when all are in range and whole (or
 * left as stored). They share one budget with the whole document: the
 * tables left alone are charged first, then the changed ones spend the
 * rest in document order. A table within its allowance (`spanAllowance`,
 * every honest one) spends nothing of it, so only tables past theirs
 * depend on that order. A table without any span (most) costs one look
 * at each cell, and a whole one a look at its cached map, which
 * prosemirror-tables reads next anyway.
 *
 * One replace step over the changed top-level blocks. The selection and
 * stored marks are mapped through the bound (which keeps every size) and
 * the fill (cells at rows' ends) as if each had its own step.
 */
function fixChangedTables(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
  writable: boolean,
  maxFillBytes: number,
): Transaction | null {
  const remote = transactions.some(fromYjs);
  const fill = writable && !remote ? maxFillBytes : -1;
  const docChanged = transactions.some((tr) => tr.docChanged);
  const changed = new Set<PMNode>([newState.doc]);
  let tables = false;
  let spanned = false;
  if (docChanged)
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
  if (fill >= 0 && selectionTables(newState.selection, fill, changed)) {
    tables = true;
    spanned ||= [...changed].some((node) => isTable(node) && hasSpans(node));
  }
  if (!tables) return null;

  const budget = spanBudget();
  if (spanned) chargeUnchanged(newState.doc, changed, budget);
  const before = newState.doc;
  const added: number[] = [];
  const pass = { changed, budget, fill };
  const doc = fixChildren(before, 0, added, (child) => fixChanged(child, pass));
  if (doc === before) return null;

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
  result.setSelection(newState.selection.map(result.doc, insertions(added)));
  if (newState.storedMarks) result.setStoredMarks(newState.storedMarks);
  // From Yjs: shown here without writing back (y-tiptap's mutex) and kept
  // out of undo. A fill for a caret is kept out of undo too; after a local
  // change, the fix joins that change's undo step.
  if (remote) result.setMeta(ySyncPluginKey, { isChangeOrigin: true });
  if (remote || !docChanged) result.setMeta("addToHistory", false);
  return result;
}

/** Cell attributes that make a table's layout. */
const SHAPE_ATTRS = new Set(["colspan", "rowspan", "colwidth"]);

/** Whether `a` and `b` are the same kind of cell, laid out alike. */
const sameShape = (a: PMNode | null | undefined, b: PMNode | null) =>
  !!a &&
  !!b &&
  a.type === b.type &&
  [...SHAPE_ATTRS].every(
    (name) => JSON.stringify(a.attrs[name]) === JSON.stringify(b.attrs[name]),
  );

/**
 * Whether replacing `from`-`to` in `doc` (closing `openStart` and
 * `openEnd` levels of it) stays in one cell of every locked table around
 * it: changes its cells' content, not its rows and cells.
 */
function staysInCells(
  doc: PMNode,
  from: number,
  to: number,
  openStart: number,
  openEnd: number,
  locked: (table: PMNode) => boolean,
): boolean {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  // The depth above which both ends, and the slice's open sides, keep
  // every node as it is.
  const kept = Math.min(
    $from.sharedDepth(to),
    $from.depth - openStart,
    $to.depth - openEnd,
  );
  for (const $pos of [$from, $to])
    for (let d = $pos.depth; d > 0; d -= 1) {
      const node = $pos.node(d);
      // Inside the cell at d + 2, or past this table's rows.
      if (isTable(node) && kept < d + 2 && locked(node)) return false;
    }
  return true;
}

/**
 * Whether local transaction `tr` leaves every locked table's rows and
 * cells as they are: it may edit inside cells, set attributes that are
 * not spans or widths, and remove or replace a whole table. A table
 * command, prosemirror-tables or a paste otherwise could add a row or a
 * cell to one, or move it out of a window's sight (deleting rows), and a
 * window or Hocus could fill it again where another had.
 */
function keepsLockedShapes(
  tr: Transaction,
  locked: (table: PMNode) => boolean,
): boolean {
  return tr.steps.every((step, i) => {
    const doc = tr.docs[i];
    if (step instanceof AttrStep) {
      if (!SHAPE_ATTRS.has(step.attr)) return true;
      const $pos = doc.resolve(step.pos);
      return staysInCells(doc, $pos.pos, $pos.pos, 0, 0, locked);
    }
    if (step instanceof ReplaceAroundStep) {
      const { from, to, gapFrom, gapTo, slice, insert } = step;
      // `setNodeMarkup` on one node: its kind and layout kept.
      if (
        insert === 1 &&
        gapFrom === from + 1 &&
        gapTo === to - 1 &&
        slice.content.childCount === 1 &&
        sameShape(doc.nodeAt(from), slice.content.firstChild)
      )
        return true;
      return staysInCells(
        doc,
        from,
        to,
        slice.openStart,
        slice.openEnd,
        locked,
      );
    }
    if (step instanceof ReplaceStep) {
      const { from, to, slice } = step;
      return staysInCells(
        doc,
        from,
        to,
        slice.openStart,
        slice.openEnd,
        locked,
      );
    }
    // Marks, document attributes: no rows or cells.
    return true;
  });
}

export const tableSpanGuardKey = new PluginKey("tableSpanGuard");

/**
 * Whether `table`, in an editor with the guard (`state`), is locked: its
 * shape needs a fill (`isRagged`) past the guard's `maxFillBytes`, so it
 * stays as stored. A large fill of column widths only locks nothing: the
 * widths stay as stored (`table-lock.ts` keeps prosemirror-tables from
 * setting them) until Hocus sets them on load.
 */
export function isLockedTable(state: EditorState, table: PMNode): boolean {
  const max = tableSpanGuardKey.get(state)?.spec.maxFillBytes;
  return isTable(table) && isRagged(table) && isLargeFill(table, max);
}

export interface TableSpanGuardOptions {
  /**
   * Whether this window may change the document, as `WriteGate` reads it.
   * A read-only window shows a short row short: a fill is a local change,
   * which `WriteGate` drops there.
   */
  canWrite: () => boolean;
  /**
   * The largest fill (`fillBytes`) a window writes; a table past it stays
   * as stored, locked. `TABLE_FILL_CLIENT_MAX_BYTES`, which Hocus reads
   * too: tests pass a smaller one, to Hocus's fill as well.
   */
  maxFillBytes: number;
}

/**
 * Bounds every changed table's spans, fills out the short rows of each a
 * local change reaches when writable, before any table plugin maps them,
 * and keeps local changes from reshaping a locked table.
 */
export const TableSpanGuard = Extension.create<TableSpanGuardOptions>({
  name: "tableSpanGuard",
  // Above the table extension's 100: its `tableEditing` plugin maps every
  // changed table in its own `appendTransaction`.
  priority: 150,

  addOptions() {
    return { canWrite: () => true, maxFillBytes: TABLE_FILL_CLIENT_MAX_BYTES };
  },

  addProseMirrorPlugins() {
    const { canWrite, maxFillBytes } = this.options;
    const locked = (table: PMNode) =>
      isRagged(table) && isLargeFill(table, maxFillBytes);
    return [
      new Plugin({
        key: tableSpanGuardKey,
        maxFillBytes,
        appendTransaction: (transactions, oldState, newState) =>
          fixChangedTables(
            transactions,
            oldState,
            newState,
            canWrite(),
            maxFillBytes,
          ),
        filterTransaction: (tr) =>
          !tr.docChanged || fromYjs(tr) || keepsLockedShapes(tr, locked),
      }),
    ];
  },
});
