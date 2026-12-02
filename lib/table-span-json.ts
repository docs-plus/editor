/**
 * Stored ProseMirror JSON with every table's spans bounded
 * (`boundTableSpans`, #397), for readers that render it without the
 * editor. Its own module so the editor's chunk group, which loads
 * `lib/table-span.ts` eagerly, never holds it: Download's lazy chunk
 * reads it through Markdown export.
 */
import {
  boundTableSpans,
  type CellSpans,
  type RawSpans,
  type SpanBudget,
  spanBudget,
} from "@/lib/table-span";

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
