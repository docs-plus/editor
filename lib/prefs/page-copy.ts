import type {
  LetterSpacing,
  PageFont,
  PageWidth,
  Spacing,
} from "@/lib/prefs/schema";

/**
 * The page controls' copy (preferences design §4.6), shared by the Page
 * popover and ⋯ › Page width. Strings only, so either lazy chunk takes it
 * without the other's code.
 */

export const WIDTH_LABELS: Record<PageWidth, string> = {
  narrow: "Narrow",
  standard: "Standard",
  wide: "Wide",
  full: "Full",
};

/** The widths in menu order, from the copy, so a menu needs no schema. */
export const WIDTH_ORDER = Object.keys(WIDTH_LABELS) as PageWidth[];

export const WIDTH_HINTS: Record<PageWidth, string> = {
  narrow: "About 60 characters per line.",
  standard: "About 70 characters per line.",
  wide: "For tables and wide images.",
  full: "Tables and images use the whole window. Text keeps a readable width.",
};

export const SPACING_LABELS: Record<Spacing, string> = {
  compact: "Compact",
  normal: "Normal",
  relaxed: "Relaxed",
};

/** Font option labels (§4.6). */
export const FONT_LABELS: Record<PageFont, string> = {
  default: "Default (Arial)",
  sans: "Sans (Inter)",
  serif: "Serif (Source Serif)",
  mono: "Mono (JetBrains Mono)",
  legible: "Legible (Atkinson Hyperlegible)",
};

/** Font order for menus and selects, from the copy. */
export const FONT_ORDER = Object.keys(FONT_LABELS) as PageFont[];

export const LETTER_LABELS: Record<LetterSpacing, string> = {
  normal: "Normal",
  wide: "Wide",
  wider: "Wider",
};

/** The scope line (§1 principle 5), or the kill switch's "not saved". */
export const SCOPE_LINE = "For all documents in this browser.";
export const NOT_SAVED_LINE =
  "This site doesn't save settings. They reset when you reload.";
export const CLASSIC_LINE =
  "You're using the previous look. Choose a style or change a setting to switch.";

/** Said on the status pill, with Retry, when the page controls' chunk fails. */
export const PAGE_LOAD_FAILED =
  "Couldn’t open page settings. Check your connection and try again.";
