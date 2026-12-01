/**
 * The ⌘K link picker (search-linking §4.2, LK2): the Hyperlink extension's
 * `createHyperlink` popover for a host with a library. Typing a web address
 * links to it as the stock popover does; typing anything else lists
 * documents by title (Documents) and this document's headings (In this
 * document). ⇥ (→ in a left-to-right field, ← in a right-to-left one) on a
 * document lists its headings; ⇧⇥ (or the opposite arrow at the field's
 * start) goes back.
 *
 * - The field is a `combobox` with `aria-activedescendant` into a
 *   `listbox` of grouped `option`s; the footer keys are its description,
 *   and the count is said once results settle (400 ms), not per key.
 * - A pick is one undo step: with a selection the selection becomes the
 *   link text; without one it inserts the title, "Title › Heading" or the
 *   heading. Yjs's capture is cut before and after, so the typing around
 *   it stays separate.
 * - The first document link this device inserts adds the one-time hint
 *   (§8) to the announcement.
 *
 * Lives in the host's lazy chunk with the rest of `lib/links/`.
 */
import {
  type CreateHyperlinkOptions,
  getDefaultController,
  toStoredLink,
} from "@docs.plus/extension-hyperlink";
import type { Editor } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

import {
  CHIP_COPY,
  inTitle as caretInTitle,
  insertDocChip,
} from "@/lib/links/doc-chip";
import {
  documentHeadings,
  headingStepGroup,
  linkFor,
  looksLikeUrl,
  markTitle,
  type PickerGroup,
  type PickerHeading,
  type PickerLibrary,
  type PickerRow,
  pickerGroups,
  type Range,
  shortPath,
} from "@/lib/links/link-picker-model";

export interface LinkPickerDeps {
  /** The library snapshot (`LibraryIndex.snapshot()`). */
  getLibrary(): PickerLibrary;
  /** The document `editor` shows, left out of Documents. */
  currentDocId(editor: Editor): string | null;
  /**
   * A closed document's headings, title first (`index.docHeadings`).
   * Without it the heading step lists only Whole document.
   */
  loadHeadings?(docId: string): Promise<readonly PickerHeading[]>;
  announce(message: string, options?: { pill?: string }): void;
  /** Whether this device has inserted a document link before. */
  hintSeen?(): boolean;
  markHintSeen?(): void;
  /**
   * Smart chips may be inserted (`NEXT_PUBLIC_DOC_CHIPS`, §4.2a C4): the
   * footer shows "Insert as: Chip | Link text".
   */
  readonly chips?: boolean;
}

export type InsertForm = "chip" | "link";

/**
 * Why a row can't be inserted as a chip here (§4.2a C4), or null: the
 * title never holds chips, and headings of other documents and web
 * addresses insert as link text in v1.
 */
export function chipRefusal(
  row: PickerRow | null,
  inTitle: boolean,
): string | null {
  if (inTitle) return CHIP_COPY.inTitle;
  if (!row) return CHIP_COPY.webAddress;
  if (row.kind === "heading") return CHIP_COPY.otherHeading;
  return null;
}

export const PICKER_COPY = {
  placeholder: "Paste a link or search documents",
  footer: "↵ Link   ⇥ Headings   esc Cancel",
  footerStep: "↵ Link   ⇧⇥ Back   esc Cancel",
  loadingHeadings: "Loading headings…",
  noResults: "No documents match.",
  invalidUrl: "Please enter a valid URL",
  firstHint:
    "Link text is part of the document. If you share it, people see the text but can't open your documents.",
  linked: (text: string) => `Linked to ${text}.`,
  count: (n: number) => (n === 1 ? "1 result" : `${n} results`),
} as const;

/** The count is spoken once typing settles (§4.2a "Inserting"). */
const COUNT_SETTLE_MS = 400;
/**
 * A closed document's headings: after this the step stops saying
 * "Loading headings…" and offers Whole document alone; an answer that
 * still comes later is shown if the step is unchanged.
 */
const HEADINGS_TIMEOUT_MS = 2_000;

let pickerSerial = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** `text` in its own direction, with `ranges` in <mark>. */
function marked(text: string, ranges: readonly Range[] = []): HTMLElement {
  const bdi = el("bdi");
  bdi.dir = "auto";
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) bdi.append(text.slice(at, start));
    bdi.append(el("mark", undefined, text.slice(start, end)));
    at = end;
  }
  if (at < text.length) bdi.append(text.slice(at));
  return bdi;
}

function rowContent(row: PickerRow): HTMLElement[] {
  switch (row.kind) {
    case "doc": {
      const parts = [marked(row.title, row.ranges)];
      if (row.path.length > 0) {
        // Read as "Q4 budget, in Work", as Quick Open's rows (§7).
        parts.push(el("span", "sr-only", ", in "));
        const path = el("span", "doc-link-picker-path");
        path.append(marked(shortPath(row.path)));
        path.title = row.path.join(" › ");
        parts.push(path);
      }
      return parts;
    }
    case "whole":
      return [el("span", undefined, "Whole document")];
    case "here":
    case "heading":
      return [marked(row.text, row.ranges)];
  }
}

/**
 * Puts the caret back in the text now, with it in view. Tiptap's
 * `focus()` waits for the next frame, and until then keys go to the
 * picker's field, which leaves the DOM 150 ms after it closes: in a
 * window that gets frames late (macOS CI) the text typed right after a
 * pick was lost, and the late frame could take focus back from a picker
 * opened again in the meantime.
 */
function focusText(editor: Editor): void {
  if (editor.isDestroyed) return;
  editor.view.focus();
  editor.commands.scrollIntoView();
}

/** Cuts Yjs's undo capture, so the pick is its own undo step. */
function stopCapturing(editor: Editor): void {
  const state = yUndoPluginKey.getState(editor.state) as
    | { undoManager?: { stopCapturing(): void } }
    | undefined;
  state?.undoManager?.stopCapturing();
}

/** Inserts the link for `row`; false when the editor refused it. */
export function insertDocLink(editor: Editor, row: PickerRow): boolean {
  const { href, text } = linkFor(row);
  if (!editor.can().setHyperlink({ href })) return false;
  stopCapturing(editor);
  const chain = editor.chain().focus();
  const ok = editor.state.selection.empty
    ? chain
        .insertContent({
          type: "text",
          text,
          marks: [{ type: "hyperlink", attrs: { href } }],
        })
        .run()
    : chain.setHyperlink({ href }).run();
  stopCapturing(editor);
  return ok;
}

/**
 * Renders `groups` into `list` as grouped `option`s with ids from
 * `optionId`; a click picks (pointer-down never takes focus). Shared by
 * the ⌘K picker and the `[[` trigger (LK3).
 */
export function fillPickerList(
  list: HTMLElement,
  groups: readonly PickerGroup[],
  optionId: (at: number) => string,
  pick: (at: number) => void,
): void {
  list.replaceChildren();
  let at = 0;
  for (const group of groups) {
    const box = el("div", "doc-link-picker-group");
    box.setAttribute("role", "group");
    const label = el("div", "doc-link-picker-group-label");
    label.id = `${optionId(-1)}-group-${group.id}`;
    label.append(marked(group.label));
    label.setAttribute("aria-hidden", "true");
    box.setAttribute("aria-labelledby", label.id);
    box.append(label);
    for (const row of group.rows) {
      const option = el("div", "doc-link-picker-option");
      option.id = optionId(at);
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.dataset.kind = row.kind;
      option.append(...rowContent(row));
      const index = at;
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => pick(index));
      box.append(option);
      at += 1;
    }
    list.append(box);
  }
}

/** Marks option `at` of `list` selected; -1 for none. Returns its id. */
export function selectOption(
  list: HTMLElement,
  optionId: (at: number) => string,
  at: number,
): string | null {
  for (const node of list.querySelectorAll<HTMLElement>("[role=option]")) {
    const selected = node.id === optionId(at);
    node.setAttribute("aria-selected", String(selected));
    if (selected) node.scrollIntoView?.({ block: "nearest" });
  }
  return at >= 0 ? optionId(at) : null;
}

export function createLinkPicker(
  options: CreateHyperlinkOptions,
  deps: LinkPickerDeps,
): HTMLElement {
  const { editor } = options;
  const id = `doc-link-picker-${++pickerSerial}`;
  const root = el("div", "hyperlink-create-popover doc-link-picker");
  const form = el("form");
  const field = el("div", "inputs-wrapper doc-link-picker-field");
  const input = el("input");
  input.type = "text";
  input.name = "hyperlink-url";
  input.placeholder = PICKER_COPY.placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.dir = "auto";
  input.value = options.attributes?.href ?? "";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", `${id}-list`);
  input.setAttribute("aria-describedby", `${id}-footer`);
  input.setAttribute("aria-label", "Link to");
  const error = el("div", "error-message", PICKER_COPY.invalidUrl);
  field.append(input, error);
  const list = el("div", "doc-link-picker-list");
  list.id = `${id}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Link targets");
  const note = el("p", "doc-link-picker-note");
  note.setAttribute("role", "status");
  const status = el("div", "sr-only");
  status.setAttribute("role", "status");
  const footer = el("div", "doc-link-picker-footer");
  footer.id = `${id}-footer`;
  const keys = el("span", "doc-link-picker-keys", PICKER_COPY.footer);
  footer.append(keys);
  // Insert as (C4): Chip with no selection, Link text with one; ⇧↵ the other.
  const titleCaret = caretInTitle(editor, editor.state.selection.from);
  let form_: InsertForm =
    deps.chips && editor.state.selection.empty ? "chip" : "link";
  const insertAs = el("div", "doc-link-picker-insert-as");
  const reason = el("span", "doc-link-picker-reason");
  const radios: Record<InsertForm, HTMLInputElement> = {
    chip: el("input"),
    link: el("input"),
  };
  if (deps.chips) {
    insertAs.setAttribute("role", "radiogroup");
    insertAs.setAttribute("aria-label", "Insert as");
    insertAs.append(el("span", "doc-link-picker-insert-label", "Insert as:"));
    for (const [value, text] of [
      ["chip", "Chip"],
      ["link", "Link text"],
    ] as const) {
      const label = el("label", "doc-link-picker-radio");
      const radio = radios[value];
      radio.type = "radio";
      radio.name = `${id}-insert-as`;
      radio.value = value;
      radio.addEventListener("change", () => {
        // A refused Chip stays unchecked; its reason is shown beside it.
        if (!(value === "chip" && refusal())) form_ = value;
        syncInsertAs();
        input.focus();
      });
      label.append(radio, text);
      insertAs.append(label);
    }
    reason.id = `${id}-reason`;
    insertAs.append(reason);
    footer.append(insertAs);
  }
  form.append(field, list, note, status, footer);
  root.append(form);

  const currentDocId = deps.currentDocId(editor);
  let groups: PickerGroup[] = [];
  let rows: PickerRow[] = [];
  let active = -1;
  /** The heading step: the document, and the query it was entered from. */
  let step: {
    doc: { docId: string; key: string; title: string };
    headings: readonly PickerHeading[] | null;
    query: string;
    serial: number;
  } | null = null;
  let stepSerial = 0;
  let countTimer: ReturnType<typeof setTimeout> | undefined;

  // Read once: the document doesn't change while the picker has focus.
  const here = documentHeadings(editor.state.doc);

  const optionId = (at: number) => `${id}-opt-${at}`;

  /** The active row's reason it can't be a chip, or null. */
  const refusal = () =>
    chipRefusal(active >= 0 ? (rows[active] ?? null) : null, titleCaret);

  const syncInsertAs = () => {
    if (!deps.chips) return;
    const why = refusal();
    radios.chip.setAttribute("aria-disabled", String(Boolean(why)));
    reason.textContent = why ?? "";
    radios.chip.checked = form_ === "chip" && !why;
    radios.link.checked = !radios.chip.checked;
  };

  const setActive = (at: number) => {
    active = at;
    const selected = selectOption(list, optionId, at);
    if (selected) input.setAttribute("aria-activedescendant", selected);
    else input.removeAttribute("aria-activedescendant");
    syncInsertAs();
  };

  const hideError = () => {
    field.classList.remove("error");
    error.classList.remove("show");
  };

  const sayCount = () => {
    clearTimeout(countTimer);
    countTimer = setTimeout(() => {
      if (root.isConnected) status.textContent = PICKER_COPY.count(rows.length);
    }, COUNT_SETTLE_MS);
  };

  const render = () => {
    const query = input.value;
    if (step) {
      groups = [headingStepGroup(step.doc, step.headings, query)];
    } else {
      groups = looksLikeUrl(query)
        ? []
        : pickerGroups({
            library: deps.getLibrary(),
            query,
            currentDocId,
            hereHeadings: here,
          });
    }
    rows = groups.flatMap((group) => group.rows);
    fillPickerList(list, groups, optionId, pick);
    list.hidden = rows.length === 0;
    input.setAttribute("aria-expanded", String(rows.length > 0));
    note.textContent =
      step && step.headings === null
        ? PICKER_COPY.loadingHeadings
        : !step && rows.length === 0 && query.trim() && !looksLikeUrl(query)
          ? PICKER_COPY.noResults
          : "";
    note.hidden = note.textContent === "";
    keys.textContent = step ? PICKER_COPY.footerStep : PICKER_COPY.footer;
    // A web address links on Enter; a search starts on its first row.
    setActive(rows.length > 0 && (step || !looksLikeUrl(query)) ? 0 : -1);
    sayCount();
  };

  const close = () => {
    clearTimeout(countTimer);
    // It fades out for up to 150 ms before it leaves the DOM: out of the
    // focus order and the accessibility tree now, so its field and rows
    // are never found next to a picker opened again in that time.
    root.inert = true;
    root.setAttribute("aria-hidden", "true");
    getDefaultController().close();
  };

  /** `other`: ⇧↵, the form not chosen (§4.2a C4). */
  const pick = (at: number, other = false) => {
    const row = rows[at];
    if (!row) return;
    const wantChip = deps.chips === true && (form_ === "chip") !== other;
    const asChip = wantChip && !chipRefusal(row, titleCaret);
    const { href, text } = linkFor(row);
    // In the text before the insert, so its `focus()` has nothing to put
    // off to the next frame (`focusText`).
    editor.view.focus();
    const ok = asChip
      ? insertDocChip(editor, href, text)
      : insertDocLink(editor, row);
    if (!ok) {
      input.focus({ preventScroll: true });
      return;
    }
    close();
    focusText(editor);
    const first = deps.hintSeen ? !deps.hintSeen() : false;
    if (first) deps.markHintSeen?.();
    deps.announce(
      first
        ? `${PICKER_COPY.linked(text)} ${PICKER_COPY.firstHint}`
        : PICKER_COPY.linked(text),
      first ? { pill: PICKER_COPY.firstHint } : undefined,
    );
  };

  const enterStep = (row: PickerRow) => {
    if (row.kind !== "doc") return;
    const serial = ++stepSerial;
    step = {
      doc: { docId: row.docId, key: row.key, title: row.title },
      headings: deps.loadHeadings ? null : [],
      query: input.value,
      serial,
    };
    input.value = "";
    render();
    if (!deps.loadHeadings) return;
    // Only for the step that asked: a later step has its own answer.
    const current = () =>
      step && step.serial === serial && root.isConnected ? step : null;
    const show = (headings: readonly PickerHeading[]) => {
      const now = current();
      if (!now) return;
      step = { ...now, headings };
      render();
    };
    const timer = setTimeout(() => {
      if (current()?.headings === null) show([]);
    }, HEADINGS_TIMEOUT_MS);
    void deps
      .loadHeadings(row.docId)
      .catch(() => [] as PickerHeading[])
      .then((headings) => {
        clearTimeout(timer);
        const stored =
          deps.getLibrary().items.find((item) => item.id === row.docId)
            ?.title ?? "";
        show(markTitle(headings, stored));
      });
  };

  const leaveStep = () => {
    if (!step) return;
    input.value = step.query;
    step = null;
    render();
  };

  const submitUrl = () => {
    const url = toStoredLink(input.value, {
      customValidator: options.validate,
    });
    if (!url || !editor.can().setHyperlink({ href: url })) {
      field.classList.add("error");
      error.classList.add("show");
      return;
    }
    const chain = editor.chain().setHyperlink({ href: url });
    if (editor.state.selection.empty) {
      chain.insertContent({ type: "text", text: url });
    }
    if (!chain.run()) return;
    close();
    focusText(editor);
  };

  const rtl = () => getComputedStyle(input).direction === "rtl";

  input.addEventListener("input", () => {
    hideError();
    render();
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const row = rows[active];
    const atEnd =
      input.selectionStart === input.value.length &&
      input.selectionEnd === input.value.length;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const forward = rtl() ? "ArrowLeft" : "ArrowRight";
    const back = rtl() ? "ArrowRight" : "ArrowLeft";
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (rows.length === 0) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setActive(
          active < 0
            ? delta > 0
              ? 0
              : rows.length - 1
            : (active + delta + rows.length) % rows.length,
        );
        return;
      }
      case "Tab":
        // A Tab the picker takes never also moves focus: the popover's own
        // Tab cycle (to the Insert as radios) must not see it.
        if (event.shiftKey) {
          if (step) {
            event.preventDefault();
            event.stopPropagation();
            leaveStep();
          }
        } else if (row?.kind === "doc") {
          event.preventDefault();
          event.stopPropagation();
          enterStep(row);
        }
        return;
      case "Escape":
        event.preventDefault();
        close();
        focusText(editor);
        return;
      case "Enter":
        // ⇧↵ inserts the other form; ↵ submits the form.
        if (event.shiftKey && active >= 0) {
          event.preventDefault();
          pick(active, true);
        }
        return;
      default:
        if (event.key === forward && atEnd && row?.kind === "doc") {
          event.preventDefault();
          enterStep(row);
        } else if (event.key === back && atStart && step) {
          event.preventDefault();
          leaveStep();
        }
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (active >= 0) pick(active);
    else if (input.value.trim()) submitUrl();
  });

  render();
  // The extension focuses the field 100 ms after it shows, and a frame is
  // already too late for a query typed right after ⌘K. It shows the picker
  // in the task that called us, so take focus once that task is done.
  queueMicrotask(() => {
    if (root.isConnected && document.activeElement !== input) {
      input.focus({ preventScroll: true });
    }
  });
  return root;
}
