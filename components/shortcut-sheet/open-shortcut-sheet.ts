/**
 * Opens the keyboard shortcut sheet from anywhere (the palette, a menu
 * intent, a Help link) without importing it: `ShortcutSheetLoader`, in the
 * app shell, listens for this event. Dependency-free.
 */
export const OPEN_SHORTCUT_SHEET_EVENT = "tinydocy:shortcut-sheet";

export function openShortcutSheet(): void {
  window.dispatchEvent(new Event(OPEN_SHORTCUT_SHEET_EVENT));
}

type SheetKeyEvent = Pick<
  KeyboardEvent,
  "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/**
 * ⌘/ (Ctrl+/ off macOS), by the physical key right of the full stop, so
 * layouts where "/" needs Shift still have it (§2.2). ⌘? (⌘⇧/) stays the
 * macOS Help menu search.
 */
export function isShortcutSheetKey(
  event: SheetKeyEvent,
  mac: boolean,
): boolean {
  const primary = mac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return primary && !event.shiftKey && !event.altKey && event.code === "Slash";
}
