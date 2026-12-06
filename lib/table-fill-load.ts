/**
 * Fills a document's large ragged tables once, when Hocus loads it (#423).
 * A ragged table (rows with too few cells) only comes from a client
 * writing Yjs by hand. An editor window fills one whose fill is small
 * (`TABLE_FILL_CLIENT_MAX_BYTES`, 64 KiB) with its next edit there, and
 * leaves a larger one as stored, its layout locked (`TableSpanGuard`):
 * its fill, over 1 MB at 14,000 short rows, took the document past the
 * size cap, so Hocus refused it and the editor went read-only. Those are
 * filled here, so the next load opens them whole. A table is filled here
 * or by a window, never both: both read `fillSize` on the same table.
 *
 * Hocus runs one load per document before any client syncs, so filling
 * here, under the server's own client id, has no second writer to race.
 * The cells go where the editor puts them: the same `fillTable`, on a
 * skeleton of each table (its rows, cells and their spans), so the
 * editor finds nothing left to fill.
 *
 * The tables read are the ones windows show, decided by the editor's own
 * schema as y-tiptap applies it (`shownTables`, #450): a node whose
 * children don't fit its content rules, of a name or with a mark the
 * schema lacks, is dropped there as in every window, with what it holds.
 * Only a table a window shows as Yjs holds it (no row or cell dropped) is
 * filled; the others spend the span budget as windows do and are left to
 * the windows' schema repair. Hocus loads that schema (the headless one,
 * about 12 MB) with the first document holding a table (`createLoadFill`).
 *
 * Not idempotent: it assumes one writer per document. Two fills of one
 * table under two client ids are two sets of cells, so:
 * - With Redis (`HOCUS_REDIS=1`), another instance may hold the document
 *   open while this one loads it, so `scripts/hocus-server.ts` calls this
 *   only when `HOCUS_TABLE_FILL_ON_LOAD=1` says there is one instance
 *   (production; off by default with Redis).
 * - If Hocus stops after clients have the fill but before it stores it
 *   (its store is debounced), the next load fills the stored table again
 *   and those clients send theirs back: each filled row then holds its new
 *   cells twice, an extra column of empty cells. Rare, and documented in
 *   `docs/operations/abuse-guardrails-runbook.md`.
 *
 * Bounded four ways:
 * - Spans: only a table whose spans `boundTableSpans` keeps as stored
 *   (in document order, sharing one budget, as the editor's first pass
 *   does) is filled. Others are the editor's to bound, so the table map
 *   here never outgrows what the editor would draw, and the size the
 *   editor reads is the size read here.
 * - Cells: only a table whose fill stays within its own allowance (one
 *   cell per row, `spanAllowance`) is filled: the #423 shape of two cells
 *   above one-cell rows, or rows a cell short here and there. The fill
 *   then adds about what the stored rows cost their writer, so a small
 *   document can't be inflated here.
 * - Lower bound: only a fill past `minFillBytes` (the windows' own limit,
 *   `TABLE_FILL_CLIENT_MAX_BYTES`) is written here; a smaller one is the
 *   windows' to write.
 * - Size: tables are filled in document order while their estimated
 *   update (`fillBytes`) fits `tableFillLimit`, a share of the room left
 *   under the document's cap; a table past what is left is skipped, and
 *   the smaller ones after it still fill. A skipped table stays as stored
 *   and locked in every window until a later load fits it.
 *
 * Yjs, ProseMirror's model and the editor's schema: no view, no DOM.
 */
import { type Node as PMNode, Schema } from "@tiptap/pm/model";
import * as Y from "yjs";

import {
  fillBytes,
  fillTable,
  isLargeFill,
  TABLE_FILL_CLIENT_MAX_BYTES,
  type TableFill,
} from "@/lib/table-fill";
import { linearTableMap } from "@/lib/table-fill-map";
import { holdsTable, type ShownRow, shownTables } from "@/lib/table-fill-shown";
import {
  boundTableSpans,
  type SpanBudget,
  spanAllowance,
  spanBudget,
} from "@/lib/table-span";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Transaction origin of the load-time fill. */
export const TABLE_FILL_ORIGIN = "table-fill-load";

/**
 * The share of a document's room under its size cap that Hocus may spend
 * filling its ragged tables when it loads: the rest stays for its
 * writers. Past it, the tables stay ragged in Yjs, and each window shows
 * them as stored with their layout locked (`TableSpanGuard`).
 */
export const TABLE_FILL_HEADROOM_SHARE = 0.5;

/** The most a load-time fill may write to a document of `docBytes`. */
export const tableFillLimit = (docBytes: number, maxDocBytes: number) =>
  Math.floor(TABLE_FILL_HEADROOM_SHARE * Math.max(0, maxDocBytes - docBytes));

const CELL_ATTRS = {
  colspan: { default: 1 },
  rowspan: { default: 1 },
  colwidth: { default: null },
};

/**
 * Tables as `fillTable` and prosemirror-tables' map read them: rows,
 * cells and the cells' spans and widths. Cell content never matters, so
 * a skeleton cell is empty. Node names are the editor's.
 */
const skeleton = new Schema({
  nodes: {
    doc: { content: "table*" },
    text: {},
    table: { content: "tableRow*", tableRole: "table" },
    tableRow: {
      content: "(tableCell | tableHeader)*",
      tableRole: "row",
    },
    tableCell: { attrs: CELL_ATTRS, tableRole: "cell" },
    tableHeader: { attrs: CELL_ATTRS, tableRole: "header_cell" },
  },
});

type Cell = {
  name: string;
  colspan: unknown;
  rowspan: unknown;
  colwidth: unknown;
};

const cellOf = (el: Y.XmlElement): Cell => ({
  name: el.nodeName,
  colspan: el.getAttribute("colspan"),
  rowspan: el.getAttribute("rowspan"),
  colwidth: el.getAttribute("colwidth"),
});

/** A stored span the editor reads as `bounded`: absent reads as 1. */
const keeps = (stored: unknown, bounded: number) => (stored ?? 1) === bounded;

const isColwidth = (value: unknown) =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) &&
    value.every((w) => typeof w === "number" && Number.isFinite(w)));

/**
 * Whether the editor shows `rows` with every span as stored, and every
 * width is one it reads. Spends `budget` as the editor's first pass does
 * first, whatever the answer: a table left as stored here still spends
 * its share in every window, and the tables after it see what is left.
 */
function spansKept(rows: Cell[][], budget: SpanBudget): boolean {
  const bounded = boundTableSpans(rows, budget);
  if (!rows.every((row) => row.every((cell) => isColwidth(cell.colwidth))))
    return false;
  return rows.every((row, r) =>
    row.every(
      (cell, i) =>
        keeps(cell.colspan, bounded[r][i].colspan) &&
        keeps(cell.rowspan, bounded[r][i].rowspan),
    ),
  );
}

/** Whether `rows` is whole at a glance: same widths, no spans, no widths. */
const plain = (rows: Cell[][]) =>
  rows.every(
    (row) =>
      row.length === rows[0].length &&
      row.every(
        (cell) =>
          (cell.colspan ?? 1) === 1 &&
          (cell.rowspan ?? 1) === 1 &&
          cell.colwidth == null,
      ),
  );

function skeletonOf(rows: Cell[][]): PMNode {
  const { table, tableRow } = skeleton.nodes;
  return table.create(
    null,
    rows.map((row) =>
      tableRow.create(
        null,
        row.map(({ name, colspan, rowspan, colwidth }) =>
          skeleton.nodes[name].create({
            colspan: colspan ?? 1,
            rowspan: rowspan ?? 1,
            colwidth: colwidth ?? null,
          }),
        ),
      ),
    ),
  );
}

/** A table to fill: its Yjs rows, its skeleton and the skeleton filled. */
type Planned = { rows: ShownRow[]; raw: PMNode; fill: TableFill };

/**
 * The tables in `fragment` to fill, in document order: of the tables a
 * window shows (`shownTables`, by the editor's `schema`), those it shows
 * as Yjs holds them, whose fill is past `minFillBytes` as a window sizes
 * it (`isLargeFill`, the same `fillSize`, which leaves out new cells'
 * widths), so a table is the window's or Hocus's, never both. A table a
 * window shows otherwise (a row or cell it drops) is left to its repair,
 * but spends the span budget as the window does. The fill's full size
 * (`fillBytes` of `fillTable`, widths included) is what counts against
 * the room left. Tables are mapped in linear time (`linearTableMap`):
 * this runs on every load, on Hocus's one event loop, and
 * prosemirror-tables' map is quadratic in rows under a rowspan.
 */
function plan(
  fragment: Y.XmlFragment,
  schema: Schema,
  minFillBytes: number,
): Planned[] {
  const budget = spanBudget();
  const planned: Planned[] = [];
  for (const { rows, whole } of shownTables(fragment, schema)) {
    const cells = rows.map((row) => row.cells.map(cellOf));
    if (!whole) {
      boundTableSpans(cells, budget);
      continue;
    }
    if (plain(cells) || !spansKept(cells, budget)) continue;
    const raw = skeletonOf(cells);
    if (!isLargeFill(raw, minFillBytes, linearTableMap)) continue;
    const fill = fillTable(raw, linearTableMap);
    const count = cells.reduce((sum, row) => sum + row.length, 0);
    if (fill && fill.cells <= spanAllowance(rows.length, count).fill)
      planned.push({ rows, raw, fill });
  }
  return planned;
}

/** A filled cell as y-tiptap writes one: non-null attributes, empty paragraph. */
function newCell(cell: PMNode): Y.XmlElement {
  const el = new Y.XmlElement(cell.type.name);
  for (const [key, value] of Object.entries(cell.attrs))
    if (value !== null) el.setAttribute(key, value);
  el.insert(0, [new Y.XmlElement("paragraph")]);
  return el;
}

/** Sets `el`'s attributes that `next` changed from `prev`, as y-tiptap would. */
function patchCell(el: Y.XmlElement, prev: PMNode, next: PMNode): void {
  for (const key of Object.keys(CELL_ATTRS)) {
    const value = next.attrs[key];
    if (value === prev.attrs[key]) continue;
    if (value === null) el.removeAttribute(key);
    else el.setAttribute(key, value);
  }
}

/** Writes one planned fill into its Yjs table. */
function apply({ rows, raw, fill }: Planned): void {
  for (let r = 0; r < rows.length; r += 1) {
    const before = raw.child(r);
    const after = fill.table.child(r);
    if (after === before) continue;
    for (let i = 0; i < before.childCount; i += 1) {
      const next = after.child(i);
      if (next !== before.child(i))
        patchCell(rows[r].cells[i], before.child(i), next);
    }
    if (after.childCount === before.childCount) continue;
    const cells: Y.XmlElement[] = [];
    for (let i = before.childCount; i < after.childCount; i += 1)
      cells.push(newCell(after.child(i)));
    const { el } = rows[r];
    el.insert(el.length, cells);
  }
}

/** Tables, the cells their fill adds and its estimate (`fillBytes`). */
export type TableFillTally = {
  tables: number;
  cells: number;
  estimatedBytes: number;
};

export type TableFillOutcome =
  | { status: "none" }
  | {
      status: "done";
      /** The tables filled. */
      filled: TableFillTally;
      /** The tables past what was left of `limitBytes`, left ragged. */
      skipped: TableFillTally;
      /** The most a fill may write to this document (`tableFillLimit`). */
      limitBytes: number;
      /** The document's encoded size before the fill. */
      docBytes: number;
    };

const tally = (): TableFillTally => ({
  tables: 0,
  cells: 0,
  estimatedBytes: 0,
});

/** `doc`'s editor fragment, or null when it has none (none is made). */
const editorFragment = (doc: Y.Doc) =>
  doc.share.has(EDITOR_FRAGMENT_NAME)
    ? doc.getXmlFragment(EDITOR_FRAGMENT_NAME)
    : null;

/** Whether `doc`'s editor fragment holds a table; reads no text. */
export function holdsTables(doc: Y.Doc): boolean {
  const fragment = editorFragment(doc);
  return fragment !== null && holdsTable(fragment);
}

/**
 * Fills the ragged tables in `doc`'s editor fragment that the editor
 * would leave as stored (fill past `minFillBytes`, by default the
 * editor's `TABLE_FILL_CLIENT_MAX_BYTES`) without narrowing their spans,
 * in document order, while their estimated size fits
 * `tableFillLimit(docBytes, maxDocBytes)`, in one transaction under
 * `doc`'s client id. A table past what is left is skipped; a smaller one
 * after it may still fill. `schema` is the editor's (the headless one):
 * it decides which tables windows show.
 */
export function fillRaggedTables(
  doc: Y.Doc,
  {
    schema,
    maxDocBytes,
    minFillBytes = TABLE_FILL_CLIENT_MAX_BYTES,
  }: { schema: Schema; maxDocBytes: number; minFillBytes?: number },
): TableFillOutcome {
  const fragment = editorFragment(doc);
  if (!fragment) return { status: "none" };
  const planned = plan(fragment, schema, minFillBytes);
  if (planned.length === 0) return { status: "none" };

  const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
  const limitBytes = tableFillLimit(docBytes, maxDocBytes);
  const filled = tally();
  const skipped = tally();
  const fits: Planned[] = [];
  for (const table of planned) {
    const bytes = fillBytes(table.fill);
    const fit = filled.estimatedBytes + bytes <= limitBytes;
    const into = fit ? filled : skipped;
    into.tables += 1;
    into.cells += table.fill.cells;
    into.estimatedBytes += bytes;
    if (fit) fits.push(table);
  }
  if (fits.length > 0)
    doc.transact(() => {
      for (const table of fits) apply(table);
    }, TABLE_FILL_ORIGIN);
  return { status: "done", filled, skipped, limitBytes, docBytes };
}

/** Document names a skipped fill is logged for, at most. */
export const TABLE_FILL_SKIP_LOG_NAMES = 1000;

/**
 * Remembers which documents' skipped fills were logged, so each is
 * logged once per Hocus process: Hocus loads a document again each time
 * a client connects after the last one left, and the skip repeats. Past
 * `TABLE_FILL_SKIP_LOG_NAMES` names it forgets them all and starts over.
 */
export function createTableFillSkipLog(cap = TABLE_FILL_SKIP_LOG_NAMES) {
  const logged = new Set<string>();
  return {
    /** Whether `documentName`'s skip is new here; records it if so. */
    first(documentName: string): boolean {
      if (logged.has(documentName)) return false;
      if (logged.size >= cap) logged.clear();
      logged.add(documentName);
      return true;
    },
  };
}

/** Where `createLoadFill` reports: Hocus's console and abuse log. */
export type LoadFillLog = {
  info(message: string): void;
  event(
    name: "table_fill_skipped" | "table_fill_failed",
    payload: Record<string, unknown>,
  ): void;
};

/** The editor's schema, imported on first use: about 12 MB and 20 ms. */
const loadHeadlessSchema = async (): Promise<Schema> =>
  (await import("@/lib/headless/headless-schema")).getHeadlessSchema();

/**
 * Hocus's load-time fill, for `afterLoadDocument`: fills `doc`'s large
 * ragged tables (`fillRaggedTables`), logs a fill, and logs a skip once per
 * document. A document without a table is left at a glance
 * (`holdsTables`), and the editor's schema (`loadSchema`) is loaded only
 * for the first one with a table, so Hocus pays for it only when it fills.
 * It never throws. A fill that throws (or a schema that fails to load) is
 * logged once per document as `table_fill_failed` (the error's name only:
 * a ProseMirror message can quote the document) and the document loads as
 * stored, since a load that fails each time would send its clients into a
 * reconnect loop that Throttle bans. The fill writes in one transaction
 * after it plans, so a throw while planning writes nothing; one while
 * writing (not expected) keeps what was written before it.
 */
export function createLoadFill(
  log: LoadFillLog,
  fill: typeof fillRaggedTables = fillRaggedTables,
  loadSchema: () => Promise<Schema> = loadHeadlessSchema,
) {
  const skips = createTableFillSkipLog();
  const failures = createTableFillSkipLog();
  let schema: Promise<Schema> | undefined;
  return async (
    doc: Y.Doc,
    documentName: string,
    maxDocBytes: number,
  ): Promise<void> => {
    let outcome: TableFillOutcome;
    try {
      if (!holdsTables(doc)) return;
      // A failed import is forgotten, so the next document tries again.
      schema ??= loadSchema().catch((error) => {
        schema = undefined;
        throw error;
      });
      outcome = fill(doc, { schema: await schema, maxDocBytes });
    } catch (error) {
      if (failures.first(documentName))
        log.event("table_fill_failed", {
          documentName,
          maxDocBytes,
          error: error instanceof Error ? error.name : typeof error,
        });
      return;
    }
    if (outcome.status !== "done") return;
    if (outcome.filled.tables > 0)
      log.info(
        `[hocus] filled ${outcome.filled.cells} cell(s) in ${outcome.filled.tables} ragged table(s) in ${JSON.stringify(documentName)}`,
      );
    if (outcome.skipped.tables > 0 && skips.first(documentName))
      log.event("table_fill_skipped", {
        documentName,
        maxDocBytes,
        ...outcome.skipped,
        filledTables: outcome.filled.tables,
        limitBytes: outcome.limitBytes,
        docBytes: outcome.docBytes,
      });
  };
}
