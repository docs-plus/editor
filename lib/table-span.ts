/**
 * Table cell spans, bounded (#397). prosemirror-tables maps a table into
 * `width × height` entries and Tiptap's table view draws one `<col>` per
 * spanned column, so a cell with `colspan="5000000"` (pasted, imported or
 * written by another client) froze the tab for 13 s. Every span is read
 * through `normalizeSpan`, with the HTML table model's own limits.
 *
 * Dependency-free: the editor chunk, the headless schema, the import
 * worker and Markdown export all read it.
 */

/** The HTML table model's largest `colspan`. */
export const MAX_TABLE_COLSPAN = 1000;

/** The HTML table model's largest `rowspan`. */
export const MAX_TABLE_ROWSPAN = 65534;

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
