/**
 * Smart chips in the editor (search-linking §4.2a): the library host's
 * `docChip` extension, passed to the editor through `linkHost.extensions`
 * (C3), so nothing here is in the editor chunk.
 *
 * - **Node view:** vanilla DOM (never React). The text is the target's
 *   current title from the index snapshot (`resolveDocLink`), or the
 *   heading's live text for a `here#` chip, else the stored `label`. A
 *   rename repaints the chip's DOM only: never a transaction.
 * - **One registry per host:** `refresh()` (debounced by the host's icon
 *   refresher) repaints the chips whose state or title changed, in one
 *   frame; unchanged chips are never touched.
 * - **Pointer and keys:** a plain click while editing collapses the
 *   selection beside the chip and opens its card; ⌘-click, a click in
 *   reading mode or read-only, and ⌥↵ next to a chip follow it; ⌘K next
 *   to a chip opens the card. Following goes through LK1's `navigate`.
 * - **Never in the title:** a local change that puts a chip in the title
 *   turns it into linked text in the same step. Code blocks can't hold
 *   inline nodes, and `marks: ""` keeps inline code off it (C9).
 * - `insertEnabled` false (`NEXT_PUBLIC_DOC_CHIPS` off) drops the paste
 *   rule, so pasted chip HTML becomes an ordinary link; chips that are
 *   already in a document still render (§4.2a Kill switch).
 */
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Mapping } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";

import { findTocAnchor } from "@/extensions/table-of-contents/table-of-contents-items";
import { UNTITLED } from "@/lib/library/tree-rows";
import { clampLabel, DOC_CHIP, DocChipNode } from "@/lib/links/doc-chip-node";
import { parseDocLink } from "@/lib/links/doc-link";
import { type LinkPresentation, presentationOf } from "@/lib/links/link-copy";
import { svgFor } from "@/lib/links/link-icon";
import type { LinkState } from "@/lib/links/resolve";

/** The hidden suffix that makes the chip's name (§4.2a States). */
export const CHIP_SUFFIX: Readonly<Record<LinkPresentation, string>> = {
  resolves: ", document",
  here: ", section",
  in_trash: ", document, in Trash",
  not_available: ", document, not in your library",
  invalid: ", needs a newer version of TinyDocy",
  unknown_form: ", needs a newer version of TinyDocy",
};

/** What a chip shows for `state`; pure, for the node view and tests. */
export function chipDisplay(
  state: LinkState | null,
  label: string,
  headingText: (tocId: string) => string | null,
): { presentation: LinkPresentation; text: string; suffix: string } {
  const shown = state ?? ({ state: "invalid" } as const);
  const presentation = presentationOf(shown.state);
  let text: string;
  switch (shown.state) {
    case "resolves":
    case "in_trash":
      text = shown.title || UNTITLED;
      break;
    case "here":
      text = headingText(shown.tocId) || label || "Section";
      break;
    case "deleted":
    case "not_in_library":
      text = label || "Document";
      break;
    default:
      text = label || "Link";
  }
  return { presentation, text, suffix: CHIP_SUFFIX[presentation] };
}

export interface DocChipDeps {
  /** LK1's resolver over the live index snapshot. */
  resolve(href: string): LinkState | null;
  /** Follows the chip's link (LK1's `navigate`). */
  follow(href: string, newTab: boolean): void;
  /** Shows the chip's card under `anchor`. */
  openCard(
    editor: Editor,
    anchor: HTMLElement,
    href: string,
    pos: number,
  ): void;
  /** Polite announcements for local actions only (§4.2a Announcements). */
  announce?(
    message: string,
    options?: { pill?: string; action?: { label: string; run(): void } },
  ): void;
  /** `NEXT_PUBLIC_DOC_CHIPS`: whether chips may be inserted (paste rule). */
  readonly insertEnabled: boolean;
  /**
   * While the library index is still loading: settles when it is ready or
   * after `timeoutMs`, whichever comes first. Null once it is ready (or
   * when the host can't tell), so a paste never waits (§4.2a C5).
   */
  indexPending?(timeoutMs: number): Promise<void> | null;
  /** Whether the first-time paste pill has been shown (§4.2a C5). */
  pasteHintSeen?(): boolean;
  markPasteHintSeen?(): void;
}

interface ChipView {
  paint(): void;
}

export interface DocChipHandle {
  /** The extension for `linkHost.extensions`. */
  readonly extension: typeof DocChipNode;
  /** Repaints chips whose state or title changed (after index events). */
  refresh(): void;
  /** Live chip views, for tests and the leak check. */
  size(): number;
}

const chipKey = new PluginKey("docChip");

/** Announcement copy for chips (§4.2a Announcements). */
export const CHIP_COPY = {
  pasted: (title: string) => `Pasted link to ${title}.`,
  pastedHint: (title: string) =>
    `Pasted link to ${title}. Undo keeps it as a link.`,
  pastedFirst: "Pasted as a chip. ⌘Z keeps it as a link.",
  keepAsLink: "Keep as Link",
  deleted: (title: string) => `Deleted link to ${title}.`,
  removed: (title: string) => `Removed link to ${title}.`,
  removedRelabel: (label: string) =>
    `Removed link. The text is now “${label}”.`,
  toChip: (title: string) => `Changed to chip: ${title}.`,
  toLink: (title: string) => `Changed to text link: ${title}.`,
  inTitle: "Chips can't go in the title.",
  webAddress: "Web addresses insert as link text.",
  otherHeading: "Headings in other documents insert as link text.",
} as const;

/** Cuts Yjs's undo capture, so what follows is its own undo step. */
export function stopCapturing(editor: Editor): void {
  const state = yUndoPluginKey.getState(editor.state) as
    | { undoManager?: { stopCapturing(): void } }
    | undefined;
  state?.undoManager?.stopCapturing();
}

/** Whether `pos` is inside the document's title (its first block). */
export function inTitle(editor: Editor, pos: number): boolean {
  const first = editor.state.doc.firstChild;
  return pos > 0 && pos < (first?.nodeSize ?? 0);
}

/** How long a paste waits for a loading library index (§4.2a C5). */
export const PASTE_INDEX_WAIT_MS = 1000;

/**
 * Inserts a chip for `href` (its label `label`) over the selection, then
 * a space unless one follows, as one undo step (§4.2a Inserting). False
 * in the title, or when the editor has no chips. `spaceAfter: false`
 * (converting a link in place) never adds the space, so a round trip
 * leaves the text around it as it was.
 */
export function insertDocChip(
  editor: Editor,
  href: string,
  label: string,
  { spaceAfter = true }: { spaceAfter?: boolean } = {},
): boolean {
  const { from, to } = editor.state.selection;
  if (!editor.schema.nodes[DOC_CHIP] || inTitle(editor, from)) return false;
  const next = editor.state.doc.resolve(to).nodeAfter;
  const spaced = !spaceAfter || (next?.isText && /^\s/.test(next.text ?? ""));
  stopCapturing(editor);
  const ok = editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, [
      { type: DOC_CHIP, attrs: { href, label: clampLabel(label) } },
      ...(spaced ? [] : [{ type: "text", text: " " }]),
    ])
    .run();
  stopCapturing(editor);
  return ok;
}

/** The one document link a paste holds (an `<a href>` alone), if any. */
function lonePastedLink(slice: {
  content: { childCount: number; firstChild: PMNode | null };
}): {
  href: string;
} | null {
  let node = slice.content.childCount === 1 ? slice.content.firstChild : null;
  // A paragraph holding only the link.
  if (node && !node.isText && node.childCount === 1) node = node.firstChild;
  if (!node?.isText) return null;
  const mark = node.marks.find((each) => each.type.name === "hyperlink");
  const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
  const link = parseDocLink(href);
  return link?.kind === "doc" ? { href } : null;
}

/** The newest item on Yjs's undo stack; undefined without Yjs's undo. */
function undoTop(editor: Editor): unknown {
  const state = yUndoPluginKey.getState(editor.state) as
    | { undoManager?: { undoStack: readonly unknown[] } }
    | undefined;
  const stack = state?.undoManager?.undoStack;
  return stack ? (stack[stack.length - 1] ?? null) : undefined;
}

/**
 * Follows the position of whatever starts at `pos` through later
 * transactions. `get()` is null once that content is deleted, or once
 * `stillValid` says no; it then stops listening.
 */
function trackPos(
  editor: Editor,
  pos: number,
  stillValid: () => boolean = () => true,
): { get(): number | null; stop(): void } {
  let at: number | null = pos;
  const stop = () => {
    at = null;
    editor.off("transaction", onTransaction);
  };
  function onTransaction({
    transaction,
  }: {
    transaction: { docChanged: boolean; mapping: Mapping };
  }) {
    if (at === null) return;
    if (transaction.docChanged) {
      const mapped = transaction.mapping.mapResult(at, 1);
      if (mapped.deletedAfter) return stop();
      at = mapped.pos;
    }
    if (!stillValid()) stop();
  }
  editor.on("transaction", onTransaction);
  return { get: () => at, stop };
}

function headingTextIn(editor: Editor, tocId: string): string | null {
  const anchor = findTocAnchor(editor.state.doc, tocId);
  return anchor ? anchor.node.textContent.trim() || UNTITLED : null;
}

/** The chip right before or after the caret (the one before first). */
export function chipBesideCaret(
  editor: Editor,
): { node: PMNode; pos: number } | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const before = $from.nodeBefore;
  if (before?.type.name === DOC_CHIP) {
    return { node: before, pos: $from.pos - before.nodeSize };
  }
  const after = $from.nodeAfter;
  if (after?.type.name === DOC_CHIP) return { node: after, pos: $from.pos };
  return null;
}

export function createDocChip(deps: DocChipDeps): DocChipHandle {
  const views = new Set<ChipView>();
  let frame = 0;

  const extension = DocChipNode.extend({
    // Ahead of the Hyperlink mark's Mod-k and Alt-Enter.
    priority: 1000,

    parseHTML() {
      return deps.insertEnabled ? (this.parent?.() ?? []) : [];
    },

    addNodeView() {
      return ({ node: initial, editor, getPos }) => {
        let node = initial;
        const dom = document.createElement("span");
        dom.className = "doc-chip";
        dom.setAttribute("role", "link");
        dom.contentEditable = "false";
        const icon = document.createElement("span");
        icon.className = "doc-chip-icon";
        icon.setAttribute("aria-hidden", "true");
        const title = document.createElement("bdi");
        title.dir = "auto";
        const suffix = document.createElement("span");
        suffix.className = "doc-chip-suffix";
        suffix.lang = "en";
        dom.append(icon, title, suffix);

        let painted = "";
        const view: ChipView = {
          paint() {
            const href = String(node.attrs.href ?? "");
            const shown = chipDisplay(
              deps.resolve(href),
              clampLabel(node.attrs.label),
              (tocId) => headingTextIn(editor, tocId),
            );
            const editable = editor.isEditable;
            const key = `${shown.presentation}\u0000${shown.text}\u0000${editable}`;
            if (key === painted) return;
            const before = painted.split("\u0000")[0];
            painted = key;
            dom.dataset.linkState = shown.presentation;
            if (before !== shown.presentation) {
              // The word joiner keeps the icon with the first word (§4.2a DOM).
              icon.replaceChildren(svgFor(shown.presentation), "⁠");
              suffix.textContent = shown.suffix;
            }
            title.textContent = shown.text;
            // A Tab stop only when reading (§4.2a DOM).
            if (editable) dom.removeAttribute("tabindex");
            else dom.tabIndex = 0;
          },
        };
        // Two chips side by side get a gap; text between them doesn't
        // count, which a `.doc-chip + .doc-chip` rule would get wrong.
        const markAdjacent = () => {
          const pos = typeof getPos === "function" ? getPos() : undefined;
          if (pos === undefined) return;
          const before = editor.state.doc.resolve(pos).nodeBefore;
          dom.classList.toggle("is-after-chip", before?.type.name === DOC_CHIP);
        };
        view.paint();
        markAdjacent();
        views.add(view);

        // Reading mode or read-only: Enter on the focused chip opens it.
        dom.addEventListener("keydown", (event) => {
          if (editor.isEditable || event.key !== "Enter") return;
          event.preventDefault();
          deps.follow(String(node.attrs.href ?? ""), event.shiftKey);
        });

        return {
          dom,
          update(next) {
            if (next.type !== node.type) return false;
            node = next;
            view.paint();
            markAdjacent();
            return true;
          },
          ignoreMutation: () => true,
          stopEvent: (event) => event.type === "keydown" && !editor.isEditable,
          destroy() {
            views.delete(view);
          },
        };
      };
    },

    addKeyboardShortcuts() {
      const { editor } = this;
      const near = () => chipBesideCaret(editor);
      return {
        "Alt-Enter": () => {
          const chip = near();
          if (!chip) return false;
          deps.follow(String(chip.node.attrs.href ?? ""), false);
          return true;
        },
        "Mod-k": () => {
          const chip = near();
          if (!chip) return false;
          const anchor = editor.view.nodeDOM(chip.pos);
          if (!(anchor instanceof HTMLElement)) return false;
          deps.openCard(
            editor,
            anchor,
            String(chip.node.attrs.href ?? ""),
            chip.pos,
          );
          return true;
        },
      };
    },

    addProseMirrorPlugins() {
      const { editor } = this;
      return [
        new Plugin({
          key: chipKey,
          // Reading mode or read-only makes chips Tab stops: repaint when
          // the editor's editability changes (`setEditable`, no transaction).
          view(view) {
            let editable = view.editable;
            return {
              update(next) {
                if (next.editable === editable) return;
                editable = next.editable;
                refresh();
              },
            };
          },
          props: {
            // A lone document link pasted with a collapsed selection becomes
            // a chip in two steps, so the first ⌘Z leaves a plain link (C5).
            // While the library index loads, the paste waits for it (at most
            // PASTE_INDEX_WAIT_MS), so the stored label is the real title.
            handlePaste(view, _event, slice) {
              if (!deps.insertEnabled || !view.state.selection.empty)
                return false;
              const pasted = lonePastedLink(slice);
              const at = view.state.selection.from;
              if (!pasted || inTitle(editor, at)) return false;
              if (!view.state.schema.marks.hyperlink) return false;
              const waiting = deps.indexPending?.(PASTE_INDEX_WAIT_MS);
              if (!waiting) {
                pasteChip(editor, at, pasted.href);
                return true;
              }
              const spot = trackPos(editor, at);
              void waiting.then(() => {
                // A remote step that replaced the spot: the caret instead.
                const pos = spot.get() ?? editor.state.selection.from;
                spot.stop();
                if (editor.isDestroyed || inTitle(editor, pos)) return;
                pasteChip(editor, pos, pasted.href);
              });
              return true;
            },
            // Backspace or Delete beside a chip removes it in one press, as
            // one undo step, and says so (§4.2a Keys).
            handleKeyDown(view, event) {
              if (event.key !== "Backspace" && event.key !== "Delete")
                return false;
              const { selection } = view.state;
              if (!selection.empty || event.isComposing) return false;
              const { $from } = selection;
              const node =
                event.key === "Backspace" ? $from.nodeBefore : $from.nodeAfter;
              if (node?.type.name !== DOC_CHIP) return false;
              const from =
                event.key === "Backspace"
                  ? $from.pos - node.nodeSize
                  : $from.pos;
              const shown = chipDisplay(
                deps.resolve(String(node.attrs.href ?? "")),
                clampLabel(node.attrs.label),
                (tocId) => headingTextIn(editor, tocId),
              );
              stopCapturing(editor);
              view.dispatch(view.state.tr.delete(from, from + node.nodeSize));
              stopCapturing(editor);
              deps.announce?.(CHIP_COPY.deleted(shown.text));
              return true;
            },
            handleClickOn(view, _pos, node, nodePos, event, direct) {
              if (!direct || node.type.name !== DOC_CHIP) return false;
              const href = String(node.attrs.href ?? "");
              const mod = event.metaKey || event.ctrlKey;
              if (!view.editable || mod) {
                deps.follow(href, mod && event.shiftKey);
                return true;
              }
              // Collapse beside the chip, on the side nearer the click.
              const dom = view.nodeDOM(nodePos);
              let after = true;
              if (dom instanceof HTMLElement) {
                const box = dom.getBoundingClientRect();
                const rtl = getComputedStyle(dom).direction === "rtl";
                const firstHalf = event.clientX < box.left + box.width / 2;
                after = rtl ? firstHalf : !firstHalf;
              }
              const at = after ? nodePos + node.nodeSize : nodePos;
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.create(view.state.doc, at),
                ),
              );
              if (dom instanceof HTMLElement) {
                deps.openCard(editor, dom, href, nodePos);
              }
              return true;
            },
            // The selection's chips take its fill (§4.2a Selection).
            decorations(state) {
              const { from, to, empty } = state.selection;
              if (empty) return null;
              const decorations: Decoration[] = [];
              state.doc.nodesBetween(from, to, (node, pos) => {
                if (node.type.name === DOC_CHIP) {
                  decorations.push(
                    Decoration.node(pos, pos + node.nodeSize, {
                      class: "is-in-selection",
                    }),
                  );
                }
              });
              return decorations.length
                ? DecorationSet.create(state.doc, decorations)
                : null;
            },
          },
          // A chip is never in the title (C-model): a local change that
          // puts one there gets linked text in its place, same step.
          appendTransaction(transactions, _old, state) {
            if (!transactions.some((tr) => tr.docChanged)) return null;
            if (transactions.some((tr) => tr.getMeta(ySyncPluginKey))) {
              return null;
            }
            const title = state.doc.firstChild;
            if (!title || title.type.name !== "heading") return null;
            const found: { pos: number; node: PMNode }[] = [];
            title.descendants((node, pos) => {
              if (node.type.name === DOC_CHIP)
                found.push({ pos: pos + 1, node });
            });
            if (found.length === 0) return null;
            const link = state.schema.marks.hyperlink;
            const tr = state.tr;
            for (const { pos, node } of found.reverse()) {
              const text = clampLabel(node.attrs.label) || "Document";
              const marks = link
                ? [link.create({ href: String(node.attrs.href ?? "") })]
                : [];
              tr.replaceWith(
                pos,
                pos + node.nodeSize,
                state.schema.text(text, marks),
              );
            }
            return tr;
          },
        }),
      ];
    },
  });

  /** Paste steps 1 and 2 at `at` (C5), then the announcement. */
  function pasteChip(editor: Editor, at: number, href: string): void {
    const { view } = editor;
    const { schema } = view.state;
    const link = schema.marks.hyperlink;
    const chipType = schema.nodes[DOC_CHIP];
    if (!link || !chipType) return;
    const state = deps.resolve(href);
    const title =
      state?.state === "resolves" || state?.state === "in_trash"
        ? state.title || UNTITLED
        : "Document";
    stopCapturing(editor);
    // A caret at `at` maps past the inserted text.
    view.dispatch(
      view.state.tr.insert(at, schema.text(title, [link.create({ href })])),
    );
    stopCapturing(editor);
    view.dispatch(
      view.state.tr.replaceWith(
        at,
        at + title.length,
        chipType.create({ href, label: clampLabel(title) }),
      ),
    );
    stopCapturing(editor);
    if (deps.pasteHintSeen?.() !== false) {
      deps.announce?.(CHIP_COPY.pasted(title));
      return;
    }
    deps.markPasteHintSeen?.();
    // Keep as Link undoes step 2 only while it is still the newest undo
    // item and the chip is still there: never the writer's later typing.
    const top = undoTop(editor);
    const chip = trackPos(editor, at, () =>
      top === undefined ? false : undoTop(editor) === top,
    );
    deps.announce?.(CHIP_COPY.pastedHint(title), {
      pill: CHIP_COPY.pastedFirst,
      action: {
        label: CHIP_COPY.keepAsLink,
        run: () => {
          const pos = chip.get();
          chip.stop();
          if (pos === null || editor.isDestroyed) return;
          if (undoTop(editor) !== top) return;
          const node = editor.state.doc.nodeAt(pos);
          if (node?.type.name !== DOC_CHIP || node.attrs.href !== href) return;
          editor.chain().focus().undo().run();
        },
      },
    });
  }

  function refresh() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const view of views) view.paint();
    });
  }

  return {
    extension,
    refresh,
    size: () => views.size,
  };
}
