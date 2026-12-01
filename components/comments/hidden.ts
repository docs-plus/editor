/**
 * Hide Comments (comments design §11.2), remembered per window: the
 * preferences design moves it out of `tinydocy-ui` into the tab's
 * `sessionStorage` slot `tinydocy-window` (`{ v: 1, hideComments }`, C14),
 * so another window of the same document still shows them. Storage that
 * throws (a private window, blocked site data) keeps the choice in memory.
 */
const KEY = "tinydocy-window";

interface WindowPrefs {
  v: 1;
  hideComments?: boolean;
}

function read(): WindowPrefs {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (parsed && typeof parsed === "object" && parsed.v === 1) return parsed;
  } catch {
    // Unreadable or blocked: the default.
  }
  return { v: 1 };
}

export const readHidden = (): boolean => read().hideComments === true;

export function writeHidden(hidden: boolean): void {
  try {
    const next: WindowPrefs = { ...read(), hideComments: hidden };
    if (!hidden) delete next.hideComments;
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Kept for this layer's life only.
  }
}
