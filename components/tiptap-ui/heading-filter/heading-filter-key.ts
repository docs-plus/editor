/**
 * ⌘⇧F / Ctrl+Shift+F, the heading filter (UX spec §4.6), as Find matches
 * its keys (`components/find/find-keys.ts`): a window listener, so it also
 * works in a read-only document (reading mode, Trash, a share view, a
 * refused document), where the editor can't take focus.
 */

type HeadingFilterKeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/**
 * The letter is `event.key` on Latin layouts (Dvorak's F is F) and the
 * physical key (`KeyF`) on others, where `event.key` is a Persian, Arabic
 * or Cyrillic letter.
 */
export function isHeadingFilterKey(event: HeadingFilterKeyEvent): boolean {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey)
    return false;
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase() === "f";
  return event.code === "KeyF";
}

/** A field or dialog that owns its keys, even inside the editor. */
const FIELD_OR_DIALOG =
  'input, textarea, select, [role="dialog"], [aria-modal="true"]';

/**
 * Whether ⌘⇧F pressed on `target` is the heading filter's: in the editor's
 * text or the page, but not in another text field (the filter's own field
 * closes the bar itself), another editable area or a dialog. Find's
 * `isFindKeyTarget`, repeated: importing the app shell's module into the
 * editor chunk splits the chunk group (measured, `find-keys.ts`).
 */
export function isHeadingFilterTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest(FIELD_OR_DIALOG)) return false;
  if (target.closest(".ProseMirror")) return true;
  return (
    target.closest('[contenteditable]:not([contenteditable="false"])') === null
  );
}
