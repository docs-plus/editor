import { type Editor, Extension } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from "@tiptap/pm/state";
import type { ReplaceStep } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

/**
 * The "/" block menu's trigger (eager, so it is as small as it can be).
 * It watches local transactions for a typed "/" where a block action can
 * go, and keeps `{ from, query }` while the menu may show. Everything
 * else (keys, the combobox attributes, the list) is the lazy menu's
 * (`components/smart-toolbar/slash/`), mounted by `SlashMenuHost` while
 * this state is open. The query is ordinary text in the document.
 */

export type SlashState =
  | { readonly open: false }
  | {
      readonly open: true;
      /** Position of the "/" itself. */
      readonly from: number;
      /** The text typed after the "/" up to the caret. */
      readonly query: string;
      /** `[[` (LK3): `from` is the first "[", the query follows "[[". */
      readonly kind?: "link";
    };

/** A longer query closes the menu ("/usr/bin…" is just text). */
export const SLASH_MAX_QUERY = 24;

const CLOSED: SlashState = { open: false };

export const slashTriggerKey = new PluginKey<SlashState>("slashTrigger");

/**
 * The "/" menu's state (`link` false) or the `[[` link trigger's (LK3,
 * read by the link host's chunk); closed in a read-only or destroyed
 * editor, or while the other one is open.
 */
export function getSlashState(editor: Editor, link = false): SlashState {
  const state =
    (!editor.isDestroyed &&
      editor.isEditable &&
      slashTriggerKey.getState(editor.state)) ||
    CLOSED;
  return state.open && !state.kind === link ? CLOSED : state;
}

/** Closes the menu, leaving "/query" as typed text (meta only). */
export function closeSlash(editor: Editor): void {
  if (slashTriggerKey.getState(editor.state)?.open) {
    editor.view.dispatch(editor.state.tr.setMeta(slashTriggerKey, true));
  }
}

/**
 * Where `tr` typed one "/" that may open the menu, else null: one local
 * insertion of exactly "/" at an empty caret (no paste, drop or remote
 * step), in a paragraph (so never the title, a heading or a code block),
 * outside inline code, at the block start or after whitespace or an
 * inline node. Ordinary typing costs the first check.
 */
function typedSlash(tr: Transaction, state: EditorState): SlashState | null {
  if (tr.steps.length !== 1) return null;
  const { from, to, slice } = tr.steps[0] as ReplaceStep;
  const text =
    slice?.content.childCount === 1 ? slice.content.firstChild : null;
  // A second "[" opens the link trigger at the first (LK3).
  const link = text?.text === "[";
  if ((text?.text !== "/" && !link) || from !== to) return null;
  if (tr.getMeta("uiEvent") || tr.getMeta(ySyncPluginKey)) return null;
  const { selection, doc } = state;
  if (!selection.empty || selection.head !== from + 1) return null;
  const $from = doc.resolve(from);
  if ($from.parent.type.name !== "paragraph") return null;
  const before = $from.nodeBefore;
  // Never in inline code: the typed character, or the first "[".
  if (
    [...text.marks, ...((link && before?.marks) || [])].some(
      (mark) => mark.type.spec.code,
    )
  )
    return null;
  const prior = before?.isText ? before.text : "";
  if (link) {
    return /(^|\s)\[$/.test(prior ?? "")
      ? { open: true, from: from - 1, query: "", kind: "link" }
      : null;
  }
  return /\S$/.test(prior ?? "") ? null : { open: true, from, query: "" };
}

/**
 * The open state after `tr`, or closed. Local steps map the "/"; a
 * remote one replaces whole blocks, so the "/" is found again from the
 * caret the binding restored. The same object when nothing changed.
 */
function track(
  prev: Extract<SlashState, { open: true }>,
  tr: Transaction,
  state: EditorState,
): SlashState {
  const { selection, doc } = state;
  const head = selection.head;
  const mark = prev.kind ? "[[" : "/";
  const from = tr.getMeta(ySyncPluginKey)
    ? head - mark.length - prev.query.length
    : tr.mapping.map(prev.from, -1);
  if (!selection.empty || from < 0 || head <= from) return CLOSED;
  const at = from + mark.length;
  if (head < at || head > doc.resolve(from).end()) return CLOSED;
  const query = doc.textBetween(at, head);
  // "1 / 2", "/usr/bin", a sentence: text, not a query. "]" ends a link
  // query ("[[x]]" stays text), and titles run longer than block names.
  if (
    doc.textBetween(from, at) !== mark ||
    query.length > (prev.kind ? 96 : SLASH_MAX_QUERY) ||
    /^\s|\s\s|[/[\]]/.test(query)
  ) {
    return CLOSED;
  }
  return from === prev.from && query === prev.query
    ? prev
    : { ...prev, from, query };
}

export const SlashTrigger = Extension.create({
  name: "slashTrigger",

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin<SlashState>({
        key: slashTriggerKey,
        state: {
          init: () => CLOSED,
          apply(tr, prev, _old, state) {
            if (!prev.open) {
              return (editor.isEditable && typedSlash(tr, state)) || prev;
            }
            if (tr.getMeta(slashTriggerKey) || tr.getMeta("blur")) {
              return CLOSED;
            }
            if (!tr.docChanged && !tr.selectionSet) return prev;
            const next = track(prev, tr, state);
            // A "/" typed into a "[[" query closes it and may open "/".
            return next.open || !prev.kind
              ? next
              : (editor.isEditable && typedSlash(tr, state)) || next;
          },
        },
      }),
    ];
  },
});
