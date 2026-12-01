import { announce } from "@/lib/announce";
import { docWidthOf, docWidthTarget, setDocWidth } from "@/lib/prefs/doc-width";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import {
  CLASSIC_TEXT_SIZE,
  effectivePage,
  PAGE_STYLES,
  type PageKnob,
  type PageKnobs,
  type PageSlot,
  type PageState,
  type PageWidth,
  stepTextSize,
  TEXT_SIZES,
  withKnob,
} from "@/lib/prefs/schema";
import { clearPage, getPrefs, setPage } from "@/lib/prefs/store-web";

/**
 * The page controls' one write path (preferences design §4.3–§4.6), shared
 * by the Page popover and ⋯ › Page width. Lazy chunks only: it imports the
 * store and the status pill's announcer, never the editor.
 */

/** The pill when the first change leaves `classic` (§4.6). */
export const LEAVING_CLASSIC = "Pages now use the new look.";

/**
 * Applies a page choice at once (§1 principle 6). The first one leaves
 * `classic` for Default plus that change and says so, with Undo: the only
 * way back, since `classic` is not a style (§4.4).
 */
export function choosePage(next: PageSlot): void {
  // `PageFrame` starts the runtime on idle; a control used first starts it.
  startPrefsRuntime();
  const leaving = getPrefs().page.style === "classic";
  setPage(next);
  if (leaving) {
    announce(LEAVING_CLASSIC, {
      done: true,
      action: { label: "Undo", run: clearPage },
    });
  }
}

export function choosePageKnob<K extends PageKnob>(
  knob: K,
  value: PageKnobs[K],
): void {
  choosePage(withKnob(getPrefs().page, knob, value));
}

/** A− / A+: one step of the ladder (`classic` steps from 15 px). */
export function stepPageTextSize(direction: 1 | -1): void {
  choosePageKnob("size", stepTextSize(getPrefs().page, direction));
}

/** The text size the page shows: the style's, or 15 px in `classic`. */
export const currentTextSize = (): number =>
  effectivePage(getPrefs().page)?.size ?? CLASSIC_TEXT_SIZE;

/** ⌘+ feedback (§4.6): "Text size 18 px", or the limit it stopped at. */
function sayTextSize(before: number): void {
  const after = currentTextSize();
  if (after !== before) announce(`Text size ${after} px`);
  else
    announce(
      after >= TEXT_SIZES[TEXT_SIZES.length - 1]
        ? "Largest text size"
        : "Smallest text size",
    );
}

/**
 * Larger or Smaller text from a menu, the palette or ⌘ + wheel, with the
 * pill. A step out of `classic` keeps the leaving-classic pill instead:
 * its Undo is the only way back (§4.4), and a size pill would replace it.
 */
export function stepTextSizeWithPill(direction: 1 | -1): void {
  const leaving = getPrefs().page.style === "classic";
  const before = currentTextSize();
  stepPageTextSize(direction);
  if (!leaving) sayTextSize(before);
}

/**
 * ⌘0 / Reset text size: the style's own size (drops the override), with
 * the pill. Nothing in `classic`, which has no style to go back to.
 */
export function resetTextSizeWithPill(): void {
  const page = getPrefs().page;
  if (page.style === "classic") return;
  const before = currentTextSize();
  choosePageKnob("size", PAGE_STYLES[page.style].size);
  if (currentTextSize() !== before) sayTextSize(before);
}

/** The width in effect; none is selected in `classic` (§4.4). */
export const pageWidthOf = (page: PageState): PageWidth | null =>
  effectivePage(page)?.width ?? null;

/** The width in effect now (⋯ › Page width reads it when it opens). */
export const currentPageWidth = (): PageWidth | null =>
  pageWidthOf(getPrefs().page);

/** Said when the library refused a document's width (it was put back). */
export const DOC_WIDTH_FAILED = "Couldn’t save this document’s width.";

const saveDocWidth = (docId: string, width: PageWidth | null) =>
  setDocWidth(docId, width).catch(() => announce(DOC_WIDTH_FAILED));

/**
 * The shown document's own width on a library host (§2.1 row 8), else
 * null: it follows the default.
 */
export function ownPageWidth(): PageWidth | null {
  const docId = docWidthTarget();
  return docId ? (docWidthOf(docId) ?? null) : null;
}

/** The width the page shows: its own, else the default. */
export const shownPageWidth = (): PageWidth | null =>
  ownPageWidth() ?? currentPageWidth();

/**
 * Width (§4.3 "Width semantics"): on a library host it is this document's,
 * and choosing the default's value removes the override (§5.8 "Never
 * written by default"); elsewhere, and in `classic`, it is the default.
 */
export function choosePageWidth(width: PageWidth): void {
  const docId = docWidthTarget();
  // `classic` has no width to differ from: the pick leaves it (§4.4).
  if (!docId || getPrefs().page.style === "classic") {
    choosePageKnob("width", width);
    return;
  }
  void saveDocWidth(docId, width === currentPageWidth() ? null : width);
}

/**
 * "Use for all documents" (§5.8): the default becomes this document's
 * width, and its own width goes. Other documents with their own keep it.
 */
export function applyWidthToAll(): void {
  const docId = docWidthTarget();
  const own = ownPageWidth();
  if (!docId || !own) return;
  choosePageKnob("width", own);
  void saveDocWidth(docId, null);
}

/** "Reset": this document follows the default again. */
export function resetDocWidth(): void {
  const docId = docWidthTarget();
  if (docId) void saveDocWidth(docId, null);
}
