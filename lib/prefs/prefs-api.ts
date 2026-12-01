/**
 * The preferences' one lazy entry (preferences design §5.5, §4.5): the
 * runtime, the store's reads and writes and the page controls' write path.
 * `PageFrame` loads it when the page is idle (and starts the runtime), and
 * the palette's prefs actions load the same module, so by the time anyone
 * presses Alt+/ the store is usually there already and the palette chunk
 * carries none of it (contract A7's 20 KB gz).
 */
export { docWidthTarget } from "@/lib/prefs/doc-width";
export {
  choosePage,
  choosePageKnob,
  choosePageWidth,
  currentPageWidth,
  currentTextSize,
  resetTextSizeWithPill,
  shownPageWidth,
  stepTextSizeWithPill,
} from "@/lib/prefs/page-choices";
export { isReadingMode, setReadingMode } from "@/lib/prefs/reading-mode";
export { startPrefsRuntime } from "@/lib/prefs/runtime";
export {
  effectivePage,
  LETTER_SPACINGS,
  PAGE_STYLE_IDS,
  PAGE_STYLES,
  SPACINGS,
  TEXT_SIZES,
} from "@/lib/prefs/schema";
export { getPrefs, setA11y, setBooleanPref } from "@/lib/prefs/store-web";
