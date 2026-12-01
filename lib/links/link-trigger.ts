/**
 * The `[[` link trigger's menu (LK3, search-linking §4.2): typing `[[` in a
 * paragraph opens the ⌘K picker's list inline, under the caret. The query
 * is ordinary text in the document, as in the "/" menu, and focus never
 * leaves the editor:
 *
 * - `[[q4` lists documents (and this document's headings) as ⌘K does;
 * - `#` switches to headings: `[[q4#trav` lists the top document's
 *   headings, `[[#risk` this document's;
 * - ↑ ↓ move, Enter replaces `[[query` with the link as one undo step,
 *   Esc closes and leaves the text, and `]]` (any `]`) closes it too.
 *
 * The eager part is the second trigger string in `slash-trigger.ts`
 * (`getSlashState(editor, true)`); this module lives in the link host's
 * lazy chunk. The combobox attributes go on `view.dom`, never
 * `aria-expanded` on the textbox (AGENTS.md).
 */
import type { Editor } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

import {
  closeSlash,
  getSlashState,
} from "@/extensions/slash-trigger/slash-trigger";
import {
  fillPickerList,
  type LinkPickerDeps,
  PICKER_COPY,
  selectOption,
} from "@/lib/links/link-picker";
import {
  documentHeadings,
  headingStepGroup,
  linkFor,
  markTitle,
  type PickerGroup,
  type PickerHeading,
  type PickerRow,
  pickerGroups,
} from "@/lib/links/link-picker-model";

export type LinkTriggerDeps = Pick<
  LinkPickerDeps,
  "getLibrary" | "loadHeadings" | "announce" | "hintSeen" | "markHintSeen"
> & {
  /** The document this editor shows, left out of Documents. */
  readonly docId: string | null;
};

/** What a `[[` query asks for. */
export type TriggerQuery =
  | { readonly kind: "search"; readonly query: string }
  | { readonly kind: "here"; readonly heading: string }
  | {
      readonly kind: "headings";
      readonly doc: string;
      readonly heading: string;
    };

/** `[[q4` searches, `[[#x` this document's headings, `[[q4#x` another's. */
export function parseTriggerQuery(query: string): TriggerQuery {
  const hash = query.indexOf("#");
  if (hash < 0) return { kind: "search", query };
  const doc = query.slice(0, hash).trim();
  const heading = query.slice(hash + 1);
  return doc ? { kind: "headings", doc, heading } : { kind: "here", heading };
}

let serial = 0;

/** The open document's headings, its title marked (the first block). */
const hereHeadings = (editor: Editor) => documentHeadings(editor.state.doc);

/**
 * Replaces `[[query` (`from` to the caret) with the link for `row`, as
 * one undo step; false when the editor refused it.
 */
export function replaceWithLink(
  editor: Editor,
  from: number,
  to: number,
  row: PickerRow,
): boolean {
  const { href, text } = linkFor(row);
  if (!editor.can().setHyperlink({ href })) return false;
  const undo = (
    yUndoPluginKey.getState(editor.state) as
      | { undoManager?: { stopCapturing(): void } }
      | undefined
  )?.undoManager;
  undo?.stopCapturing();
  const mark = editor.schema.marks.hyperlink?.create({ href });
  if (!mark) return false;
  // The typed "[[query" marks (bold, a colour) stay on the link text.
  const kept = editor.state.doc.resolve(from + 1).marks();
  const tr = editor.state.tr.replaceWith(
    from,
    to,
    editor.schema.text(text, mark.addToSet(kept)),
  );
  // The link ends here: what is typed next is plain text.
  tr.removeStoredMark(mark.type);
  editor.view.dispatch(tr.scrollIntoView());
  undo?.stopCapturing();
  return true;
}

export interface LinkTrigger {
  dispose(): void;
}

/** Watches `editor` for `[[` and shows the menu while it is open. */
export function installLinkTrigger(
  editor: Editor,
  deps: LinkTriggerDeps,
): LinkTrigger {
  const id = `doc-link-trigger-${++serial}`;
  const optionId = (at: number) => `${id}-opt-${at}`;
  const root = document.createElement("div");
  root.className = "hyperlink-create-popover doc-link-picker doc-link-trigger";
  const list = document.createElement("div");
  list.id = `${id}-list`;
  list.className = "doc-link-picker-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Link targets");
  const note = document.createElement("p");
  note.className = "doc-link-picker-note";
  note.setAttribute("role", "status");
  root.append(list, note);

  const headings = new Map<string, readonly PickerHeading[] | null>();
  let rows: PickerRow[] = [];
  let active = -1;
  let shownFor = "";

  const dom = editor.view.dom;
  const setActive = (at: number) => {
    active = at;
    const selected = selectOption(list, optionId, at);
    if (selected) dom.setAttribute("aria-activedescendant", selected);
    else dom.removeAttribute("aria-activedescendant");
  };

  const hide = () => {
    if (!root.isConnected) return;
    root.remove();
    dom.removeAttribute("aria-activedescendant");
    dom.removeAttribute("aria-controls");
    shownFor = "";
    rows = [];
    active = -1;
  };

  const headingsOf = (docId: string) => {
    if (headings.has(docId)) return headings.get(docId) ?? null;
    if (!deps.loadHeadings) return [];
    headings.set(docId, null);
    void deps
      .loadHeadings(docId)
      .catch(() => [])
      .then((loaded) => {
        const stored =
          deps.getLibrary().items.find((item) => item.id === docId)?.title ??
          "";
        headings.set(docId, markTitle(loaded, stored));
        shownFor = "";
        update();
      });
    return null;
  };

  const groupsFor = (
    query: string,
  ): { groups: PickerGroup[]; loading: boolean } => {
    const parsed = parseTriggerQuery(query);
    const library = deps.getLibrary();
    if (parsed.kind === "search") {
      return {
        groups: pickerGroups({
          library,
          query: parsed.query,
          currentDocId: deps.docId,
          hereHeadings: hereHeadings(editor),
        }),
        loading: false,
      };
    }
    if (parsed.kind === "here") {
      const groups = pickerGroups({
        library: { items: [], folders: [] },
        query: parsed.heading,
        currentDocId: deps.docId,
        hereHeadings: hereHeadings(editor),
      });
      return { groups, loading: false };
    }
    const top = pickerGroups({
      library,
      query: parsed.doc,
      currentDocId: deps.docId,
      hereHeadings: [],
    })[0]?.rows[0];
    if (top?.kind !== "doc") return { groups: [], loading: false };
    const loaded = headingsOf(top.docId);
    return {
      groups: [headingStepGroup(top, loaded, parsed.heading)],
      loading: loaded === null,
    };
  };

  const pick = (at: number) => {
    const state = getSlashState(editor, true);
    const row = rows[at];
    if (!state.open || !row) return;
    if (
      !replaceWithLink(editor, state.from, editor.state.selection.head, row)
    ) {
      return;
    }
    hide();
    const { text } = linkFor(row);
    const first = deps.hintSeen ? !deps.hintSeen() : false;
    if (first) deps.markHintSeen?.();
    deps.announce(
      first
        ? `${PICKER_COPY.linked(text)} ${PICKER_COPY.firstHint}`
        : PICKER_COPY.linked(text),
      first ? { pill: PICKER_COPY.firstHint } : undefined,
    );
  };

  const place = (from: number) => {
    try {
      const at = editor.view.coordsAtPos(from);
      const width = Math.min(460, window.innerWidth - 16);
      root.style.position = "fixed";
      root.style.zIndex = "50";
      root.style.top = `${at.bottom + 6}px`;
      root.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - width - 8))}px`;
    } catch {
      hide();
    }
  };

  function update() {
    const state = getSlashState(editor, true);
    if (!state.open) {
      hide();
      return;
    }
    const key = `${state.from}:${state.query}`;
    if (key === shownFor) return;
    shownFor = key;
    const { groups, loading } = groupsFor(state.query);
    rows = groups.flatMap((group) => group.rows);
    fillPickerList(list, groups, optionId, pick);
    list.hidden = rows.length === 0;
    note.textContent = loading
      ? PICKER_COPY.loadingHeadings
      : rows.length === 0
        ? PICKER_COPY.noResults
        : "";
    note.hidden = note.textContent === "";
    if (!root.isConnected) document.body.append(root);
    dom.setAttribute("aria-controls", list.id);
    place(state.from);
    setActive(rows.length > 0 ? 0 : -1);
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!root.isConnected || event.isComposing) return;
    if (!(event.target instanceof Node) || !dom.contains(event.target)) return;
    const n = rows.length;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        if (n === 0) return;
        event.preventDefault();
        event.stopPropagation();
        setActive(
          event.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n,
        );
        return;
      case "Enter":
        if (active < 0 || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        pick(active);
        return;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeSlash(editor);
        return;
    }
  };

  editor.on("transaction", update);
  editor.on("blur", hide);
  window.addEventListener("keydown", onKeyDown, true);
  return {
    dispose() {
      editor.off("transaction", update);
      editor.off("blur", hide);
      window.removeEventListener("keydown", onKeyDown, true);
      hide();
    },
  };
}
