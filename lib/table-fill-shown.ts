/**
 * Which tables an editor window shows of a Yjs document, decided by the
 * editor schema's content rules as y-tiptap applies them (#450), for the
 * load-time fill (`lib/table-fill-load.ts`).
 *
 * y-tiptap builds each node from the children it could build, with
 * `createChecked`: it drops an element whose name the schema lacks, whose
 * attributes it can't compute, or whose built children don't fit the
 * type's content (`contentMatch`, and the marks the type allows), and a
 * text holding an embed or a mark the schema lacks (or whose attributes
 * it can't compute). The window's schema repair (`repairKnownMisfit`)
 * then deletes what was dropped. This walk decides the same, without
 * building a node: one pass over each top-level block that holds a table,
 * each element read once, so it stays linear in the document.
 *
 * The top level isn't checked as a whole: y-tiptap builds each top-level
 * block on its own. This models the window's first pass only, not what its
 * repair does afterwards: the repair's top-level fit can wrap stray rows
 * into a new table, which then spends the span budget, so on such
 * hand-written shapes Hocus and windows can still disagree. An element
 * named `text` (which the repair deletes) is refused by the document guard
 * (`isAllowedNodeName`), so only a document stored before that refusal
 * can hold one.
 */
import type {
  AttributeSpec,
  Attrs,
  ContentMatch,
  MarkType,
  NodeType,
  Schema,
} from "@tiptap/pm/model";
import * as Y from "yjs";

import { markNameFromKey } from "@/lib/schema-names";

/** The editor's table node, as Yjs names it. */
const TABLE_NAME = "table";

/** A shown table's row in Yjs and the cells a window shows of it. */
export type ShownRow = { el: Y.XmlElement; cells: Y.XmlElement[] };

export type ShownTable = {
  el: Y.XmlElement;
  /** The rows a window shows, each with the cells it shows. */
  rows: ShownRow[];
  /**
   * Whether the window shows the table as Yjs holds it: nothing dropped
   * between its rows or in a row (an empty text is nothing). Inside a cell
   * may differ: it doesn't change the table's shape.
   */
  whole: boolean;
};

type Run = { insert: unknown; attributes?: Record<string, unknown> };

const isOrHoldsTable = (el: Y.XmlElement): boolean =>
  el.nodeName === TABLE_NAME || holdsTable(el);

/** Whether `parent` holds a `table` element at any depth; reads no text. */
export function holdsTable(parent: Y.XmlFragment | Y.XmlElement): boolean {
  for (const child of parent.toArray())
    if (child instanceof Y.XmlElement && isOrHoldsTable(child)) return true;
  return false;
}

const strictTypes = new WeakMap<NodeType | MarkType, boolean>();

/**
 * Whether computing `type`'s attributes can throw: one has no default or
 * a validator. None does in the editor's schema today.
 */
function isStrict(type: NodeType | MarkType): boolean {
  let strict = strictTypes.get(type);
  if (strict === undefined) {
    const attrs = Object.values(
      (type.spec.attrs ?? {}) as Record<string, AttributeSpec>,
    );
    strict = attrs.some(
      (attr) => !Object.hasOwn(attr, "default") || attr.validate !== undefined,
    );
    strictTypes.set(type, strict);
  }
  return strict;
}

/** Whether `build` doesn't throw: attributes ProseMirror computes. */
function builds(build: () => unknown): boolean {
  try {
    build();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether y-tiptap builds text from `runs` (it drops the whole Y.XmlText
 * otherwise): text only, every attribute a mark the schema knows, its
 * attributes ones the mark computes.
 */
function showsText(runs: readonly Run[], schema: Schema): boolean {
  for (const { insert, attributes } of runs) {
    if (typeof insert !== "string") return false;
    for (const key in attributes) {
      const mark = schema.marks[markNameFromKey(key)];
      if (!mark) return false;
      if (
        isStrict(mark) &&
        !builds(() => mark.create(attributes[key] as Attrs))
      )
        return false;
    }
  }
  return true;
}

/**
 * The tables a window shows of `fragment`, in document order (a table
 * before the ones nested in its cells, as the window's span guard reads
 * them).
 */
export function shownTables(
  fragment: Y.XmlFragment,
  schema: Schema,
): ShownTable[] {
  const tables: ShownTable[] = [];
  const rowCells = new Map<
    Y.XmlElement,
    { cells: Y.XmlElement[]; whole: boolean }
  >();
  const textType = schema.nodes.text;

  /** The type y-tiptap builds `el` as, or null when it drops it. */
  const walk = (el: Y.XmlElement): NodeType | null => {
    const type = schema.nodes[el.nodeName];
    if (!type) return null;
    const role = type.spec.tableRole;
    // Tables nested here, dropped with `el` if it is.
    const at = tables.length;
    const table: ShownTable | null =
      role === "table" ? { el, rows: [], whole: true } : null;
    if (table) tables.push(table);
    const kept: Y.XmlElement[] | null =
      role === "table" || role === "row" ? [] : null;
    let whole = true;
    let match: ContentMatch | null = type.contentMatch;
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlElement) {
        const childType = walk(child);
        if (!childType) {
          whole = false;
          continue;
        }
        kept?.push(child);
        match = match.matchType(childType);
      } else if (child instanceof Y.XmlText) {
        const runs = child.toDelta() as Run[];
        if (!showsText(runs, schema)) {
          whole = false;
          continue;
        }
        for (const { attributes } of runs) {
          match = match?.matchType(textType) ?? null;
          for (const key in attributes)
            if (!type.allowsMarkType(schema.marks[markNameFromKey(key)]))
              match = null;
          if (!match) break;
        }
      }
      // The content can't fit any more: `el` is dropped.
      if (!match) break;
    }
    if (
      !match?.validEnd ||
      (isStrict(type) && !builds(() => type.create(el.getAttributes())))
    ) {
      tables.length = at;
      return null;
    }
    if (role === "row" && kept) rowCells.set(el, { cells: kept, whole });
    if (table && kept) {
      table.rows = kept.map((row) => ({
        el: row,
        cells: rowCells.get(row)?.cells ?? [],
      }));
      table.whole = whole && kept.every((row) => rowCells.get(row)?.whole);
    }
    return type;
  };

  for (const child of fragment.toArray())
    if (child instanceof Y.XmlElement && isOrHoldsTable(child)) walk(child);
  return tables;
}
