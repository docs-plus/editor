/**
 * Tiptap's table cells with `colspan` and `rowspan` clamped where cell HTML
 * is parsed (#397; `lib/table-span.ts`): paste, and the import's schema
 * parse, which uses the headless schema. Without collaboration imports, so
 * the import worker's schema stays small.
 */
import { TableCell, TableHeader } from "@tiptap/extension-table";

import {
  MAX_TABLE_COLSPAN,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
} from "@/lib/table-span";

const spanAttributes = () => ({
  colspan: {
    default: 1,
    parseHTML: (element: HTMLElement) =>
      normalizeSpan(element.getAttribute("colspan"), MAX_TABLE_COLSPAN),
  },
  rowspan: {
    default: 1,
    parseHTML: (element: HTMLElement) =>
      normalizeSpan(element.getAttribute("rowspan"), MAX_TABLE_ROWSPAN),
  },
});

/** Tiptap's table cell with spans clamped on parse. */
export const SpanSafeTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...spanAttributes() };
  },
});

/** Tiptap's table header cell with spans clamped on parse. */
export const SpanSafeTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...spanAttributes() };
  },
});
