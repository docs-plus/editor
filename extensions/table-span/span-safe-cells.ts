/**
 * Tiptap's table cells with `colspan` and `rowspan` bounded where cell
 * HTML is parsed (#397; `lib/table-span.ts`): paste, and the import's
 * schema parse, which uses the headless schema. A cell's spans depend on
 * its whole table (its width and height), so the first cell parsed
 * bounds every cell of its `<table>` at once. Every table of one parse
 * shares one budget (`spanBudget`): the tables under one root node, in
 * one task. Without collaboration imports, so the import worker's schema
 * stays small.
 */
import { TableCell, TableHeader } from "@tiptap/extension-table";

import {
  boundTableSpans,
  type CellSpans,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
  type SpanBudget,
  spanBudget,
} from "@/lib/table-span";

/**
 * One parse's state: a budget per root node (a paste's or an import's
 * detached container) and each parsed cell's bounded spans, filled a
 * table at a time. Dropped when the task's synchronous parse is over, so
 * a later parse (of a live document, whose cells may have been redrawn or
 * whose table may have changed since) bounds every table afresh.
 */
type Parse = {
  budgets: Map<Node, SpanBudget>;
  bounded: WeakMap<Element, CellSpans>;
};

let parse: Parse | null = null;

function currentParse(): Parse {
  if (!parse) {
    parse = { budgets: new Map(), bounded: new WeakMap() };
    queueMicrotask(() => {
      parse = null;
    });
  }
  return parse;
}

function budgetFor(table: Element): SpanBudget {
  const { budgets } = currentParse();
  const root = table.getRootNode();
  let budget = budgets.get(root);
  if (!budget) {
    budget = spanBudget();
    budgets.set(root, budget);
  }
  return budget;
}

const isCell = (element: Element) =>
  element.localName === "td" || element.localName === "th";

/** The table's rows as the parser reads them: its own, not a nested table's. */
function rowsOf(table: Element): Element[][] {
  const rows: Element[][] = [];
  const addRow = (tr: Element) => rows.push([...tr.children].filter(isCell));
  for (const child of table.children) {
    if (child.localName === "tr") addRow(child);
    else if (/^t(?:head|body|foot)$/.test(child.localName))
      for (const tr of child.children) if (tr.localName === "tr") addRow(tr);
  }
  return rows;
}

/** Whether `cell` is in one of `table`'s own rows, as `rowsOf` reads them. */
function inRowsOf(table: Element, cell: Element): boolean {
  const row = cell.parentElement;
  if (row?.localName !== "tr") return false;
  const group = row.parentElement;
  return (
    group === table ||
    (group?.parentElement === table &&
      /^t(?:head|body|foot)$/.test(group.localName))
  );
}

/** Bounds every cell in `table`'s own rows (`Parse.bounded`). */
function boundTable(table: Element, bounded: WeakMap<Element, CellSpans>) {
  const rows = rowsOf(table);
  const raw = rows.map((row) =>
    row.map((td) => ({
      colspan: td.getAttribute("colspan"),
      rowspan: td.getAttribute("rowspan"),
    })),
  );
  for (const [r, row] of boundTableSpans(raw, budgetFor(table)).entries())
    for (const [i, cellSpans] of row.entries())
      bounded.set(rows[r][i], cellSpans);
}

const NO_SPANS: CellSpans = { colspan: 1, rowspan: 1 };

function spansOf(cell: HTMLElement): CellSpans {
  const table = cell.closest("table");
  // A cell outside any table (a stray fragment) knows no rows.
  if (!table)
    return {
      colspan: normalizeSpan(cell.getAttribute("colspan"), MAX_TABLE_COLUMNS),
      rowspan: normalizeSpan(cell.getAttribute("rowspan"), MAX_TABLE_ROWSPAN),
    };
  const { bounded } = currentParse();
  // The first cell of a table this parse reads bounds the whole table; a
  // cell drawn since (not yet in `bounded`) bounds it again.
  if (!bounded.has(cell) && inRowsOf(table, cell)) boundTable(table, bounded);
  // A cell outside its table's rows (a DOM the HTML parser didn't fix up)
  // is outside the table's bound, so it spans nothing, and never reads the
  // whole table: that was quadratic (4,000 such cells took 8 s).
  return bounded.get(cell) ?? NO_SPANS;
}

const spanAttributes = () => ({
  colspan: {
    default: 1,
    parseHTML: (element: HTMLElement) => spansOf(element).colspan,
  },
  rowspan: {
    default: 1,
    parseHTML: (element: HTMLElement) => spansOf(element).rowspan,
  },
});

/** Tiptap's table cell with spans bounded on parse. */
export const SpanSafeTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...spanAttributes() };
  },
});

/** Tiptap's table header cell with spans bounded on parse. */
export const SpanSafeTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...spanAttributes() };
  },
});
