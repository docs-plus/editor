/**
 * Table cell spans, bounded per table (#397). prosemirror-tables maps a
 * table into `width × height` entries, `fixTables` fills every short row
 * out to the table's width with real cells, and Tiptap's table view draws
 * one `<col>` per column, so spans alone could freeze the tab: a
 * `colspan="5000000"` took 13 s, and a row of 100 cells with colspan 1,000
 * (10 KB) or one wide cell above 100 one-cell rows (12 KB, 100,001 cells
 * filled in) cost as much again. Every reader of a table's spans (the
 * parse, `TableSpanGuard`, HTML export, previews and Markdown export) goes
 * through `boundTableSpans`, so they all agree.
 *
 * Dependency-free: the editor chunk, the headless schema, the import
 * worker and the exports all read it.
 */

/** The widest a table's spans may make it: the HTML table model's largest `colspan`. */
export const MAX_TABLE_COLUMNS = 1000;

/** The HTML table model's largest `rowspan`. */
export const MAX_TABLE_ROWSPAN = 65534;

/**
 * The most map entries (`width × height`) spans may give a table: about
 * 100 ms of `fixTables` fill in Chromium at worst, and a 40 KB map. A
 * table's own cells always fit (the bound never drops below its widest
 * row's cell count), so it only binds where spans make a table wider than
 * its cells do, which a well-formed table never needs.
 */
export const TABLE_SPAN_AREA_BUDGET = 10_000;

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
 * ends at the last row, no cell overlaps another, and the table maps to
 * at most `TABLE_SPAN_AREA_BUDGET` entries, or its own cells' area if
 * that is larger. A well-formed table within those comes back unchanged.
 * `O(rows × width)`, the cost of the table plugin's own map.
 */
export function boundTableSpans(
  rows: readonly (readonly RawSpans[])[],
): CellSpans[][] {
  let cells = 0;
  for (const row of rows) cells = Math.max(cells, row.length);
  const width = Math.max(
    cells,
    Math.min(
      MAX_TABLE_COLUMNS,
      Math.floor(TABLE_SPAN_AREA_BUDGET / Math.max(rows.length, 1)),
    ),
  );
  // Rowspans can push a later row's cells past the width; dropping them
  // always fits, since each row then needs only its own cells.
  return placeCells(rows, width, true) ?? placeCells(rows, width, false);
}

function placeCells(
  rows: readonly (readonly RawSpans[])[],
  width: number,
  keepRowspans: true,
): CellSpans[][] | null;
function placeCells(
  rows: readonly (readonly RawSpans[])[],
  width: number,
  keepRowspans: false,
): CellSpans[][];
function placeCells(
  rows: readonly (readonly RawSpans[])[],
  width: number,
  keepRowspans: boolean,
): CellSpans[][] | null {
  /** The row each column is free again from, past a rowspan above. */
  const freeFrom = new Uint32Array(width);
  const out: CellSpans[][] = [];
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    const placed: CellSpans[] = [];
    let col = 0;
    for (let i = 0; i < row.length; i += 1) {
      while (col < width && freeFrom[col] > r) col += 1;
      const later = row.length - 1 - i;
      if (col + later >= width) return null;
      const limit = Math.min(
        normalizeSpan(row[i].colspan, MAX_TABLE_COLUMNS),
        width - col - later,
      );
      let colspan = 1;
      while (colspan < limit && freeFrom[col + colspan] <= r) colspan += 1;
      const rowspan = keepRowspans
        ? Math.min(
            normalizeSpan(row[i].rowspan, MAX_TABLE_ROWSPAN),
            rows.length - r,
          )
        : 1;
      if (rowspan > 1) freeFrom.fill(r + rowspan, col, col + colspan);
      placed.push({ colspan, rowspan });
      col += colspan;
    }
    out.push(placed);
  }
  return out;
}

/** ProseMirror JSON, as far as tables are concerned. */
type JsonNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
};

/**
 * `node` with every table's spans bounded (`boundTableSpans`), for
 * readers that render stored JSON without the editor (HTML export, the
 * desktop's previews): a span from Yjs is never written back clamped by
 * a read-only window or a remote change. Returns `node` itself, and
 * shares every unchanged subtree, when nothing is out of range.
 */
export function boundTablesInJSON<T extends JsonNode>(node: T): T {
  const content = node.content;
  if (!content) return node;
  const bounded =
    node.type === "table" ? boundTableSpans(content.map(rowCells)) : null;
  const next = mapShared(content, (child, r) =>
    bounded ? withRowSpans(child, bounded[r]) : boundTablesInJSON(child),
  );
  return next === content ? node : { ...node, content: next };
}

const rowCells = (row: JsonNode): RawSpans[] =>
  (row.content ?? []).map((cell) => cell.attrs ?? {});

/** A table row with `spans` on its cells, and the tables inside them bounded. */
function withRowSpans(row: JsonNode, spans: readonly CellSpans[]): JsonNode {
  const cells = row.content;
  if (!cells) return row;
  const next = mapShared(cells, (cell, i) => {
    const inner = boundTablesInJSON(cell);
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
