/**
 * Which window the menu acts on and mirrors (#216 review). The focused
 * document window, else the newest one when the app has no focused
 * window; never a document behind a focused Settings window: then the
 * menu sends no document intents and shows the empty state.
 * Electron-free.
 */
export function menuTarget<W extends { id: number }>(
  focused: W | null,
  isDocument: (id: number) => boolean,
  newestDocument: () => W | null,
): W | null {
  if (focused) return isDocument(focused.id) ? focused : null;
  return newestDocument();
}
