/**
 * Table cell spans, bounded per pass (#397). prosemirror-tables maps a
 * table into `width × height` entries, `fixTables` fills every short row
 * out to the table's width with real cells, and Tiptap's table view draws
 * one `<col>` per column, so spans alone could freeze the tab: a
 * `colspan="5000000"` took 13 s, and a few KB of wide cells above short
 * rows, repeated over 100 tables or nested in each other, filled in
 * 900,000 cells. Every reader of a table's spans (the parse,
 * `TableSpanGuard`, HTML export, previews and Markdown export) goes
 * through `boundTableSpans`, so they all agree.
 *
 * Two budgets, shared by every table one pass bounds (one paste or
 * parse, one `boundTablesInJSON`, and in the editor the whole document:
 * `TableSpanGuard` charges the tables it leaves alone first):
 * - **Fill** (`TABLE_FILL_BUDGET`): the cells `fixTables` will add.
 * - **Span map** (`TABLE_SPAN_MAP_BUDGET`): the map entries spans add
 *   beyond each cell's own one, which also bounds the `<col>`s spans add.
 *
 * Each table first spends its own allowance (`spanAllowance`: one fill
 * cell per row, four map entries per cell) and draws on the shared
 * budgets only past it. An honest table (merges up to 2 × 2 throughout,
 * a ragged row here and there) stays within its allowance, so its bound
 * is a function of the table alone: the same in every pass, whatever came
 * before it, and it comes back unchanged. A table past its allowance that
 * fits what is left of the budgets also keeps every span; one that
 * doesn't is narrowed until it does, and once the budgets are spent it is
 * no wider than its allowance lets it be (at least its widest row's cell
 * count). Only those tables depend on what the pass bounded before them.
 * A table's own cells never count, so content always fits, and the total
 * stays bounded by the document's size: at most one fill cell per row and
 * four map entries per cell beyond the budgets.
 *
 * Dependency-free: the editor chunk, the headless schema, the import
 * worker and the exports all read it.
 */

/** The widest a table's spans may make it: the HTML table model's largest `colspan`. */
export const MAX_TABLE_COLUMNS = 1000;

/** The HTML table model's largest `rowspan`. */
export const MAX_TABLE_ROWSPAN = 65534;

/**
 * The most cells `fixTables` may add to the tables one pass bounds:
 * about 200 ms of fill in Chromium (9,900 cells pasted in 209 ms).
 */
export const TABLE_FILL_BUDGET = 10_000;

/**
 * The most map entries spans may add, beyond each cell's own one, to the
 * tables one pass bounds; it also caps the `<col>`s spans add. Measured
 * in Chromium: 300 one-row colspan-1,000 tables (250,300 `<col>`s) paste
 * in about 150 ms, and prosemirror-tables' map (a plain array rebuilt on
 * each change to its table) costs about 1 ms per 100,000 entries. Honest
 * merges sit far below it, so it never cuts them: a 200-row Gantt chart
 * with merged months and a merged bar on every row adds about 640, and a
 * document at the 2 MB size cap (about 60,000 cells) merged 2 × 2
 * throughout adds about 180,000.
 */
export const TABLE_SPAN_MAP_BUDGET = 250_000;

/**
 * The fill cells a table may need without drawing on the shared budget:
 * one per row, so an honest ragged table (a row a cell short here and
 * there) is never narrowed.
 */
export const FILL_ALLOWANCE_PER_ROW = 1;

/**
 * The map entries a table's spans may add per cell without drawing on the
 * shared budget. Four covers 2 × 2 merges throughout a table (three
 * entries per cell) or a colspan of 5 on every cell, far past the honest
 * shapes measured: a 200-row Gantt chart adds 0.06 per cell, a sheet with
 * a merged pair per row 0.01. It bounds the map by the document's size:
 * at most five entries per cell plus `TABLE_SPAN_MAP_BUDGET`, about
 * 550,000 (5 ms to map, all of it) at the 2 MB cap's 60,000 cells.
 */
export const MAP_ALLOWANCE_PER_CELL = 4;

/** What is left of one pass's budgets; `boundTableSpans` spends it. */
export type SpanBudget = { fill: number; map: number };

/** A fresh budget, for one pass. */
export const spanBudget = (): SpanBudget => ({
  fill: TABLE_FILL_BUDGET,
  map: TABLE_SPAN_MAP_BUDGET,
});

/** What a table of `rows` rows and `cells` cells may spend on its own. */
export const spanAllowance = (rows: number, cells: number): SpanBudget => ({
  fill: FILL_ALLOWANCE_PER_ROW * rows,
  map: MAP_ALLOWANCE_PER_CELL * cells,
});

/**
 * `value` as a span: a whole number from 1 to `max`. Anything that isn't a
 * positive number (absent, 0, negative, NaN, text) is 1; a numeric string
 * reads as its number, as `parseInt` reads the attribute.
 */
export function normalizeSpan(value: unknown, max: number): number {
  const n =
    typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.floor(n), max);
}

/** A cell's spans as stored or parsed: anything, read by `normalizeSpan`. */
export type RawSpans = {
  readonly colspan?: unknown;
  readonly rowspan?: unknown;
};

export type CellSpans = { colspan: number; rowspan: number };

/**
 * Each cell's spans in a table given as rows of cells, bounded so that:
 * every row is at most `MAX_TABLE_COLUMNS` wide (a colspan takes only the
 * columns left in its row, one kept for each later cell), every rowspan
 * ends at the last row, no cell overlaps another, and the table spends at
 * most what is left of `budget` (see the module comment), which it
 * spends. A table without spans spends nothing and comes back as is.
 * `O(cells)`, or `O(rows × width)` (the table plugin's own map) while a
 * rowspan is open.
 */
export function boundTableSpans(
  rows: readonly (readonly RawSpans[])[],
  budget: SpanBudget = spanBudget(),
): CellSpans[][] {
  const height = rows.length;
  let spanned = false;
  let cells = 0;
  let widest = 0;
  let widestSum = 0;
  let rowspanColumns = 0;
  const table = rows.map((row, r) => {
    cells += row.length;
    widest = Math.max(widest, row.length);
    let sum = 0;
    const out = row.map((cell): CellSpans => {
      const colspan = normalizeSpan(cell.colspan, MAX_TABLE_COLUMNS);
      const rowspan = Math.min(
        normalizeSpan(cell.rowspan, MAX_TABLE_ROWSPAN),
        height - r,
      );
      if (colspan > 1 || rowspan > 1) spanned = true;
      if (rowspan > 1) rowspanColumns += colspan;
      sum += colspan;
      return { colspan, rowspan };
    });
    widestSum = Math.max(widestSum, sum);
    return out;
  });
  if (!spanned) return table;

  // No row is wider than its own colspans plus every rowspan above it.
  const cap = Math.max(
    widest,
    Math.min(MAX_TABLE_COLUMNS, widestSum + rowspanColumns),
  );
  let placed = placeCells(table, cap);
  const own = spanAllowance(height, cells);
  // Past the table's own allowance: what it draws on the shared budgets.
  const fill = (p: Placed) => Math.max(0, p.width * height - p.area - own.fill);
  const map = (p: Placed) => Math.max(0, p.area - cells - own.map);
  if (fill(placed) > budget.fill || map(placed) > budget.map) {
    // At this width the whole map, less the table's own cells, fits what
    // is left of both budgets plus the allowance: fill and span map are
    // each at most that.
    const room = Math.min(budget.fill + own.fill, budget.map + own.map) + cells;
    placed = placeCells(
      table,
      Math.max(widest, Math.min(placed.width, Math.floor(room / height))),
    );
  }
  spend(budget, { fill: fill(placed), map: map(placed) });
  return placed.spans;
}

/**
 * What a table spends of the shared budgets as it stands (nothing without
 * spans, or within its allowance), for tables already bounded.
 */
export function spanCost(rows: readonly (readonly RawSpans[])[]): SpanBudget {
  const left = {
    fill: Number.MAX_SAFE_INTEGER,
    map: Number.MAX_SAFE_INTEGER,
  };
  boundTableSpans(rows, left);
  return {
    fill: Number.MAX_SAFE_INTEGER - left.fill,
    map: Number.MAX_SAFE_INTEGER - left.map,
  };
}

/** Takes `cost` from what is left of `budget`. */
export function spend(budget: SpanBudget, cost: SpanBudget): void {
  budget.fill = Math.max(0, budget.fill - cost.fill);
  budget.map = Math.max(0, budget.map - cost.map);
}

type Placed = {
  spans: CellSpans[][];
  /** The table plugin's width: its widest row, rowspans from above counted. */
  width: number;
  /** The map entries the cells cover. */
  area: number;
};

/**
 * `table` placed in at most `width` columns, as the table plugin maps it.
 * Rowspans can push a later row's cells past the width; dropping them
 * always fits when `width` is at least the widest row's cell count, since
 * each row then needs only its own cells.
 */
function placeCells(table: readonly CellSpans[][], width: number): Placed {
  return place(table, width, true) ?? (place(table, width, false) as Placed);
}

function place(
  table: readonly CellSpans[][],
  width: number,
  keepRowspans: boolean,
): Placed | null {
  /** The row each column is free again from, past a rowspan above. */
  const freeFrom = new Uint32Array(width);
  /** The row every column is free again from: no scans below it. */
  let allFreeFrom = 0;
  const spans: CellSpans[][] = [];
  let used = 0;
  let area = 0;
  for (let r = 0; r < table.length; r += 1) {
    const row = table[r];
    const blocked = allFreeFrom > r;
    const placed: CellSpans[] = [];
    let col = 0;
    for (let i = 0; i < row.length; i += 1) {
      if (blocked) while (col < width && freeFrom[col] > r) col += 1;
      const later = row.length - 1 - i;
      if (col + later >= width) return null;
      const limit = Math.min(row[i].colspan, width - col - later);
      let colspan = limit;
      if (blocked) {
        colspan = 1;
        while (colspan < limit && freeFrom[col + colspan] <= r) colspan += 1;
      }
      const rowspan = keepRowspans ? row[i].rowspan : 1;
      if (rowspan > 1) {
        freeFrom.fill(r + rowspan, col, col + colspan);
        allFreeFrom = Math.max(allFreeFrom, r + rowspan);
      }
      placed.push({ colspan, rowspan });
      area += colspan * rowspan;
      col += colspan;
    }
    // A rowspan's columns past a later row's last cell end no further
    // right than in the rowspan's own row.
    used = Math.max(used, col);
    spans.push(placed);
  }
  return { spans, width: used, area };
}

/** ProseMirror JSON, as far as tables are concerned. */
type JsonNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
};

/**
 * `node` with every table's spans bounded (`boundTableSpans`), all of
 * them from one budget, for readers that render stored JSON without the
 * editor (HTML and Markdown export, the desktop's previews): a span from
 * Yjs is never written back clamped by a read-only window or a remote
 * change. Returns `node` itself, and shares every unchanged subtree, when
 * nothing is out of range.
 */
export function boundTablesInJSON<T extends JsonNode>(node: T): T {
  return boundJSON(node, spanBudget());
}

function boundJSON<T extends JsonNode>(node: T, budget: SpanBudget): T {
  const content = node.content;
  if (!content) return node;
  // A table before the tables nested in its cells: document order.
  const bounded =
    node.type === "table"
      ? boundTableSpans(content.map(rowCells), budget)
      : null;
  const next = mapShared(content, (child, r) =>
    bounded
      ? withRowSpans(child, bounded[r], budget)
      : boundJSON(child, budget),
  );
  return next === content ? node : { ...node, content: next };
}

const rowCells = (row: JsonNode): RawSpans[] =>
  (row.content ?? []).map((cell) => cell.attrs ?? {});

/** A table row with `spans` on its cells, and the tables inside them bounded. */
function withRowSpans(
  row: JsonNode,
  spans: readonly CellSpans[],
  budget: SpanBudget,
): JsonNode {
  const cells = row.content;
  if (!cells) return row;
  const next = mapShared(cells, (cell, i) => {
    const inner = boundJSON(cell, budget);
    const { colspan, rowspan } = spans[i];
    const attrs = inner.attrs ?? {};
    return (attrs.colspan ?? 1) === colspan && (attrs.rowspan ?? 1) === rowspan
      ? inner
      : { ...inner, attrs: { ...attrs, colspan, rowspan } };
  });
  return next === cells ? row : { ...row, content: next };
}

/** `items` through `map`, or `items` itself when `map` changed none. */
function mapShared<T>(items: T[], map: (item: T, index: number) => T): T[] {
  let next: T[] | null = null;
  for (let i = 0; i < items.length; i += 1) {
    const item = map(items[i], i);
    if (item === items[i]) continue;
    next ??= items.slice();
    next[i] = item;
  }
  return next ?? items;
}
