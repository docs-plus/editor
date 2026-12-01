/**
 * The link card's edits (search-linking §4.5a): Remove Link and Use
 * Current Title act on the link the card belongs to, found from its anchor
 * element, not on the selection, because the hover card opens without
 * moving the caret. Each is one transaction, so one undo step.
 */
import { type Editor, getMarkRange } from "@tiptap/core";

/** The document range of the `hyperlink` mark the anchor renders. */
export function linkRangeAt(
  editor: Editor,
  link: Element,
): { from: number; to: number } | null {
  const type = editor.schema.marks.hyperlink;
  if (!type || editor.isDestroyed || !editor.view.dom.contains(link)) {
    return null;
  }
  const href = link.getAttribute("href");
  let pos: number;
  try {
    pos = editor.view.posAtDOM(link, 0);
  } catch {
    return null;
  }
  // `posAtDOM` lands at the link's start; look one step in, so the range
  // found is this link's and not a link that ends where it starts.
  const $pos = editor.state.doc.resolve(
    Math.min(pos + 1, editor.state.doc.content.size),
  );
  const range =
    getMarkRange($pos, type, href ? { href } : undefined) ??
    getMarkRange(editor.state.doc.resolve(pos), type);
  return range ?? null;
}

/** Removes the link, keeping its text. */
export function removeLinkAt(editor: Editor, link: Element): boolean {
  const range = linkRangeAt(editor, link);
  const type = editor.schema.marks.hyperlink;
  if (!range || !type || !editor.isEditable) return false;
  editor.view.dispatch(editor.state.tr.removeMark(range.from, range.to, type));
  return true;
}

/** Replaces the link's text with `text`, keeping its marks. */
export function replaceLinkText(
  editor: Editor,
  link: Element,
  text: string,
): boolean {
  const range = linkRangeAt(editor, link);
  if (!range || !text || !editor.isEditable) return false;
  // The marks of the link's first character, the link included:
  // `insertText` would drop the link, which isn't inclusive at its end.
  const { state } = editor;
  const marks = state.doc.nodeAt(range.from)?.marks ?? [];
  editor.view.dispatch(
    state.tr.replaceWith(range.from, range.to, state.schema.text(text, marks)),
  );
  return true;
}

/**
 * Runs a card action that closes the card. When focus was in the card (the
 * ⋯ menu, a button the pointer pressed), it goes back to the editor with
 * the selection unchanged, unless the action moved it somewhere else (a
 * document it opened). Focus never falls to `body`, where keys go nowhere.
 */
export async function returningFocus(
  card: Element,
  editor: Editor,
  run: () => unknown,
): Promise<void> {
  const held = card.contains(document.activeElement);
  await run();
  if (!held || editor.isDestroyed) return;
  const active = document.activeElement;
  if (!active || active === document.body || card.contains(active)) {
    editor.view.focus();
  }
}
