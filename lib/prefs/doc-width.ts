import type { PageWidth } from "@/lib/prefs/page-metrics";

/**
 * A document's own page width (preferences design §2.1 row 8, §5.8), on
 * library hosts only: the desktop app now (`doc_view` through main), the
 * web library later (W5, IndexedDB). The public sandbox installs no store,
 * so it has the app-wide width only (C7) and nothing here runs.
 *
 * The host installs a `DocWidthStore`, and says which document the window
 * shows; `PageFrame` reads the width before the editor mounts and the page
 * controls write it. A per-document cache with listeners, so a change
 * re-renders the frame only, never the editor. No imports beyond a type:
 * the desktop shell takes it eagerly.
 */

export interface DocWidthStore {
  read(docId: string): Promise<PageWidth | null>;
  write(docId: string, width: PageWidth | null): Promise<void>;
}

let store: DocWidthStore | null = null;
let shown: string | null = null;
const widths = new Map<string, PageWidth | null>();
const listeners = new Set<() => void>();
const pending = new Map<string, Promise<PageWidth | null>>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** The library host's store; returns the uninstall. */
export function installDocWidthStore(next: DocWidthStore): () => void {
  store = next;
  return () => {
    if (store !== next) return;
    store = null;
    widths.clear();
    pending.clear();
    notify();
  };
}

/** Listens to every change here: a width, or which document is shown. */
export function subscribeDocWidths(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The document this window shows (the frame sets it), on a library host. */
export function showDocument(docId: string | null): void {
  if (shown === docId) return;
  shown = docId;
  notify();
}

/** A library host installed a store: documents can keep their own width. */
export const hasDocWidths = (): boolean => store !== null;

/** The shown document, when it can keep a width of its own. */
export const docWidthTarget = (): string | null => (store ? shown : null);

/**
 * The document's own width: `undefined` until read, then the width or
 * null (it follows the default).
 */
export const docWidthOf = (docId: string): PageWidth | null | undefined =>
  widths.get(docId);

/** How long a failed read waits before its one retry. */
export const DOC_WIDTH_RETRY_MS = 750;

/**
 * Reads the document's width (concurrent calls share the read). A failed
 * read (the library is busy or closing: `rate_limited`) resolves with the
 * default so the page shows, leaves the entry unset and tries once more
 * after `DOC_WIDTH_RETRY_MS`; the frame then picks the width up.
 */
export function loadDocWidth(docId: string): Promise<PageWidth | null> {
  if (widths.has(docId)) return Promise.resolve(widths.get(docId) ?? null);
  const current = store;
  if (!current) return Promise.resolve(null);
  let read = pending.get(docId);
  if (!read) {
    read = fetchWidth(current, docId)
      .catch(() => {
        setTimeout(() => {
          if (store === current && !widths.has(docId))
            fetchWidth(current, docId).catch(() => undefined);
        }, DOC_WIDTH_RETRY_MS);
        return null;
      })
      .finally(() => pending.delete(docId));
    pending.set(docId, read);
  }
  return read;
}

/** One read through `current`, kept unless the store changed meanwhile. */
function fetchWidth(
  current: DocWidthStore,
  docId: string,
): Promise<PageWidth | null> {
  return current.read(docId).then((width) => {
    if (store === current && !widths.has(docId)) {
      widths.set(docId, width);
      notify();
    }
    return widths.get(docId) ?? width;
  });
}

/**
 * Forgets the document's width, so its next show reads it again: another
 * window may have changed it meanwhile. The frame calls it when it stops
 * showing the document.
 */
export function forgetDocWidth(docId: string): void {
  if (!widths.delete(docId)) return;
  notify();
}

/**
 * Sets the document's own width at once and stores it; `null` follows the
 * default again. A failed write puts the old width back and rejects.
 */
export async function setDocWidth(
  docId: string,
  width: PageWidth | null,
): Promise<void> {
  const current = store;
  if (!current) return;
  const before = widths.get(docId) ?? null;
  widths.set(docId, width);
  notify();
  try {
    await current.write(docId, width);
  } catch (error) {
    if (store === current && widths.get(docId) === width) {
      widths.set(docId, before);
      notify();
    }
    throw error;
  }
}

/**
 * Settings reset (or put back) every document's own width: forget them
 * all and read the shown document's again.
 */
export function refreshDocWidths(): void {
  widths.clear();
  notify();
  if (shown) void loadDocWidth(shown);
}
