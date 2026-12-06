/**
 * Keeps the table commands and prosemirror-tables off a table that is
 * still ragged (#423): rows short of cells, as a collaborator's raw Yjs
 * write left it. `TableSpanGuard` fills a short table with this window's
 * next edit there, or as soon as the caret lands in it, but leaves one
 * whose fill is large as stored, its layout locked, until Hocus fills it
 * on a later load. While ragged, prosemirror-tables' map of the table has
 * holes (cells at offset 0) and cells it can't find, so its commands, cell
 * selection, arrow keys, triple click, paste of cells and column resizing
 * could make broken steps or throw (`findCell`). Here:
 *
 * - the structure commands (rows, columns, merge and split, headers, cell
 *   attributes, cell selection) are disabled, so every toolbar, menu,
 *   palette and shortcut that asks `editor.can()` shows them disabled;
 * - prosemirror-tables' own key, mouse, paste and fix-up handlers, and
 *   column resizing, stand aside, so the browser and ProseMirror move the
 *   caret as in any text;
 * - its `fixTables` also leaves a table whose column widths alone need
 *   fixing past the guard's limit (not ragged, not locked) as stored;
 * - a locked table shows a short note (`LockedTableView`).
 *
 * Typing in a ragged table's cells works as anywhere else.
 */
import type { Node as TiptapNode } from "@tiptap/core";
import { TableView } from "@tiptap/extension-table";
import type { Node as PMNode, ResolvedPos, Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import {
  CellSelection,
  columnResizingPluginKey,
  tableEditingKey,
} from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

import { t } from "@/lib/i18n/t-core";
import { isLargeFill, isRagged } from "@/lib/table-fill";

import { setColumnFloor } from "./column-floor";
import {
  changedDescendants,
  fromYjs,
  isLockedTable,
  tableSpanGuardKey,
} from "./table-span-guard";

const isTable = (node: PMNode) => node.type.spec.tableRole === "table";

/**
 * Whether `node` is a table with short rows or spans to fix (`isRagged`);
 * column widths that disagree leave its map whole.
 */
const ragged = (node: PMNode) => isTable(node) && isRagged(node);

/** The innermost table around `$pos` that is ragged, if any. */
function raggedAround($pos: ResolvedPos): PMNode | null {
  for (let d = $pos.depth; d > 0; d -= 1)
    if (ragged($pos.node(d))) return $pos.node(d);
  return null;
}

/** The ragged table the selection is in (or selects), if any. */
function raggedAtSelection(state: EditorState): PMNode | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && ragged(selection.node))
    return selection.node;
  return raggedAround(selection.$from) ?? raggedAround(selection.$to);
}

/** The ragged table holding the table cell `event` happened in, if any. */
function raggedAtEvent(view: EditorView, event: Event): PMNode | null {
  const target = event.target;
  const cell = target instanceof Element ? target.closest("td, th") : null;
  if (!cell || !view.dom.contains(cell)) return null;
  try {
    return raggedAround(view.state.doc.resolve(view.posAtDOM(cell, 0)));
  } catch {
    return null;
  }
}

/** The commands that read or change a table's layout. */
const STRUCTURE_COMMANDS = [
  "addColumnBefore",
  "addColumnAfter",
  "deleteColumn",
  "addRowBefore",
  "addRowAfter",
  "deleteRow",
  "mergeCells",
  "splitCell",
  "toggleHeaderColumn",
  "toggleHeaderRow",
  "toggleHeaderCell",
  "mergeOrSplit",
  "setCellAttribute",
  "setCellSelection",
] as const;

type CommandFactory = (
  ...args: never[]
) => (props: { state: EditorState }) => boolean;

/** `commands` with each structure command off in a ragged table. */
function lockCommands(
  commands: Record<string, CommandFactory>,
): Record<string, CommandFactory> {
  const out = { ...commands };
  for (const name of STRUCTURE_COMMANDS) {
    const command = commands[name];
    if (!command) continue;
    out[name] =
      (...args) =>
      (props) =>
        !raggedAtSelection(props.state) && command(...args)(props);
  }
  return out;
}

/** `slice`'s text, for a paste of cells into a locked table. */
const cellText = (slice: Slice) =>
  slice.content.textBetween(0, slice.content.size, " ", " ").trim();

const isCellSlice = (slice: Slice) =>
  /^(row|cell|header_cell)$/.test(
    slice.content.firstChild?.type.spec.tableRole ?? "",
  );

/**
 * prosemirror-tables 1.8.5's errors when its map can't place pasted cells
 * (`insertCells`: a cell, a row's child or the table gone from where the
 * map has it), all thrown before its one dispatch.
 */
const PLACEMENT_ERRORS =
  /^(No cell with offset|No table found|Not a table node|No cell found around|Index \d+ out of range)/;

const cantPlace = (error: unknown) =>
  error instanceof Error && PLACEMENT_ERRORS.test(error.message);

/**
 * prosemirror-tables' paste of cells into a whole table, or false (the
 * plain paste) where it throws: 1.8.5 can't place some pasted spans, as on
 * main (`findCell` on its new cell selection, or the table gone from
 * where its map has it). Any other error is logged before the plain paste
 * takes over. If the paste went in before a throw, it isn't pasted again.
 */
export function pasteCells(
  plugin: Plugin,
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
): boolean {
  const before = view.state.doc;
  try {
    return !!plugin.spec.props?.handlePaste?.call(plugin, view, event, slice);
  } catch (error) {
    if (!cantPlace(error))
      console.warn("[table-lock] pasting cells failed; pasting as text", error);
    return view.state.doc !== before;
  }
}

/**
 * `tableEditing`'s plugin, standing aside in a ragged table: no cell
 * selection, arrow-key or paste handling there, and no fix-up of a
 * ragged table (`TableSpanGuard` fills the ones it fills) or of a
 * change from Yjs, which a window would only show, not write.
 */
function lockTableEditing(plugin: Plugin): Plugin {
  const { spec } = plugin;
  const props = spec.props ?? {};
  const append = spec.appendTransaction;
  return new Plugin({
    ...spec,
    props: {
      ...props,
      handleDOMEvents: {
        ...props.handleDOMEvents,
        mousedown: (view, event) =>
          !raggedAtEvent(view, event) &&
          !!props.handleDOMEvents?.mousedown?.call(plugin, view, event),
      },
      handleTripleClick: (view, pos, event) =>
        !raggedAround(view.state.doc.resolve(pos)) &&
        !!props.handleTripleClick?.call(plugin, view, pos, event),
      handleKeyDown: (view, event) =>
        !raggedAtSelection(view.state) &&
        !!props.handleKeyDown?.call(plugin, view, event),
      handlePaste(view, event, slice) {
        const table = raggedAtSelection(view.state);
        if (!table) return pasteCells(plugin, view, event, slice);
        // A locked table takes no cells: their text goes in instead.
        if (!isCellSlice(slice) || !isLockedTable(view.state, table))
          return false;
        view.dispatch(
          view.state.tr.insertText(cellText(slice)).scrollIntoView(),
        );
        return true;
      },
    },
    appendTransaction(transactions, oldState, state) {
      if (raggedAtSelection(state)) return leaveCells(state);
      const remote = transactions.some(fromYjs);
      const skip =
        remote || leavesAsStored(oldState.doc, state.doc, maxFill(state));
      return (
        append?.call(plugin, transactions, skip ? state : oldState, state) ??
        null
      );
    },
  });
}

/**
 * A caret in the head cell of a cell selection over a ragged table, which
 * prosemirror-tables' paste of cells over a rowspan can leave (its map of
 * the table has holes), or null.
 */
function leaveCells(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof CellSelection)) return null;
  const inside = state.doc.resolve(selection.$headCell.pos + 1);
  return state.tr.setSelection(TextSelection.near(inside));
}

/** The guard's fill limit in `state` (`TableSpanGuard`'s `maxFillBytes`). */
const maxFill = (state: EditorState): number | undefined =>
  tableSpanGuardKey.get(state)?.spec.maxFillBytes;

/**
 * Whether a table that changed from `old` to `cur` is one `TableSpanGuard`
 * left as stored: still ragged, or with column widths to set past `max`.
 * prosemirror-tables would fix it a step per short row or per cell (52 s
 * for 3,000 widths), and write that past the editor's share; Hocus sets
 * them on load (`lib/table-fill-load.ts`).
 *
 * The skip covers the whole transaction: prosemirror-tables 1.8.5 fixes
 * every changed table in one call and exports no per-table fix. Another
 * table changed in the same transaction then goes unfixed by it. The
 * guard fills a small ragged one itself, so only an empty table
 * (`zero_sized`, which prosemirror-tables deletes) waits for the next
 * change that leaves such a table alone.
 */
function leavesAsStored(old: PMNode, cur: PMNode, max?: number): boolean {
  let found = false;
  changedDescendants(old, cur, 0, (node) => {
    if (found || node.isTextblock || node.isLeaf) return false;
    found = isTable(node) && (isRagged(node) || isLargeFill(node, max));
    return !found;
  });
  return found;
}

/**
 * Column resizing's plugin, standing aside over a ragged table: no resize
 * handle, so no drag (a width set on a locked table is refused anyway).
 */
function lockColumnResizing(plugin: Plugin): Plugin {
  const { spec } = plugin;
  const props = spec.props ?? {};
  const events = props.handleDOMEvents ?? {};
  // Over a ragged table: drop a handle left from another table, and let
  // the event on to the plugins after this one.
  const standAside = (view: EditorView, event: Event) => {
    if (!raggedAtEvent(view, event)) return false;
    if ((columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1) > -1)
      view.dispatch(
        view.state.tr.setMeta(columnResizingPluginKey, { setHandle: -1 }),
      );
    return true;
  };
  return new Plugin({
    ...spec,
    props: {
      ...props,
      handleDOMEvents: {
        ...events,
        mousemove: (view, event) =>
          !standAside(view, event) &&
          !!events.mousemove?.call(plugin, view, event),
        mousedown: (view, event) =>
          !raggedAtEvent(view, event) &&
          !!events.mousedown?.call(plugin, view, event),
      },
    },
  });
}

/** Tiptap's table plugins, each standing aside in a ragged table. */
function lockPlugins(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => {
    const { key } = plugin.spec;
    if (key === tableEditingKey) return lockTableEditing(plugin);
    if (key === columnResizingPluginKey) return lockColumnResizing(plugin);
    return plugin;
  });
}

/**
 * Tiptap's table view, with a note on a locked table: its layout can't
 * change until Hocus fills it on a later load. Out of the content, so it
 * never reaches the document, and read with the table (`role="note"`).
 * It also keeps the table's column floor (`setColumnFloor`, #505).
 */
export class LockedTableView extends TableView {
  private note: HTMLElement | null = null;

  constructor(
    node: PMNode,
    cellMinWidth: number,
    private readonly view?: EditorView,
    HTMLAttributes?: Record<string, unknown>,
  ) {
    super(node, cellMinWidth, view, HTMLAttributes);
    setColumnFloor(this.table, node);
    this.showNote(node);
  }

  update(node: PMNode): boolean {
    if (!super.update(node)) return false;
    setColumnFloor(this.table, node);
    this.showNote(node);
    return true;
  }

  private showNote(node: PMNode) {
    const locked = !!this.view && isLockedTable(this.view.state, node);
    if (!locked) {
      this.note?.remove();
      this.note = null;
      return;
    }
    // Read on each update: a catalog loaded after the note was drawn shows
    // with the next one (the locale itself changes on reload).
    const text = t(
      "core.table.locked",
      "This table is incomplete, so its layout can't be changed here.",
    );
    if (!this.note) {
      const note = document.createElement("div");
      note.className = "table-locked-note";
      note.setAttribute("role", "note");
      note.contentEditable = "false";
      this.dom.insertBefore(note, this.table);
      this.note = note;
    }
    if (this.note.textContent !== text) this.note.textContent = text;
  }
}

/**
 * `table` (Tiptap's table, or one extended from it) with its structure
 * commands and plugins standing aside in a ragged table and a note on a
 * locked one.
 */
export function withTableLock<T extends TiptapNode>(table: T): T {
  return table.extend({
    addOptions() {
      return { ...this.parent?.(), View: LockedTableView };
    },
    addCommands() {
      return lockCommands(
        (this.parent?.() ?? {}) as Record<string, CommandFactory>,
      ) as never;
    },
    addProseMirrorPlugins() {
      return lockPlugins(this.parent?.() ?? []);
    },
  }) as T;
}
