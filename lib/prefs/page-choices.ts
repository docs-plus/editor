import { announce } from "@/lib/announce";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import {
  effectivePage,
  type PageKnob,
  type PageKnobs,
  type PageSlot,
  type PageState,
  type PageWidth,
  stepTextSize,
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

/** The width in effect; none is selected in `classic` (§4.4). */
export const pageWidthOf = (page: PageState): PageWidth | null =>
  effectivePage(page)?.width ?? null;

/** The width in effect now (⋯ › Page width reads it when it opens). */
export const currentPageWidth = (): PageWidth | null =>
  pageWidthOf(getPrefs().page);
