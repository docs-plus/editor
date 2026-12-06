/**
 * Page and writing preferences (preferences design §2.1, §5.2–§5.9): ids,
 * allowlists, defaults and the pure resolvers. No DOM and no React, so the
 * desktop main process, both stores, the boot script generator and tests
 * import it alike. Never imported by the editor chunk: eager editor code
 * reads the `<html>` attributes this module decides instead.
 *
 * Nothing here is ever written to the Y.Doc (details §1 rule 6).
 */

import {
  LOOK_STORAGE_KEY,
  PREFS_VERSION,
  UI_STORAGE_KEY,
} from "@/lib/prefs/keys";
import {
  CARD_PADDING_REM,
  CLASSIC_CARD_PX,
  cardWidthFor,
  dockMinPxFor,
  FULL_CARD_MEASURE,
  FULL_TEXT_MEASURE,
  OUTLINE_DOCK_EXTRA_PX,
  PAGE_MEASURES,
  type PageWidth,
} from "@/lib/prefs/page-metrics";
import {
  LEGACY_KEY_PREFIX,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "@/lib/theme";

export {
  LOOK_STORAGE_KEY,
  PREFS_VERSION,
  UI_STORAGE_KEY,
} from "@/lib/prefs/keys";
/**
 * `tinydocy-look` (§5.6): what the page falls back to without a page slot.
 * `new` falls back to Default; `classic-kept` to `classic`, and only a
 * browser that keeps the previous look on purpose carries it (today the
 * e2e and baseline suites seed it; nothing in the app writes it). The
 * `classic` marker that older builds wrote for every returning browser is
 * not in the list: the boot script reads it as missing and writes `new`,
 * which moves those browsers to the new look once (owner decision,
 * 2026-12-06).
 */
export const LOOK_MARKERS = ["new", "classic-kept"] as const;
export type LookMarker = (typeof LOOK_MARKERS)[number];
/** The marker of a browser that keeps the previous look on purpose. */
export const KEPT_CLASSIC_MARKER = "classic-kept" satisfies LookMarker;

/** Payloads larger than this are ignored unread (as `remembered-choice`). */
export const MAX_UI_PAYLOAD_CHARS = 64 * 1024;

/** Owner Q1: 14–32 px, default 16, applied in rem of the browser's size. */
export const TEXT_SIZES = [14, 16, 18, 20, 24, 28, 32] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
/** What the stepper shows in `classic` (the previous look's paragraph size). */
export const CLASSIC_TEXT_SIZE = 15;

/** Line lengths in em of the text size; Full keeps text to 46 em. */
export const PAGE_WIDTHS = Object.keys(PAGE_MEASURES) as PageWidth[];
export type { PageWidth };
export { FULL_TEXT_MEASURE, PAGE_MEASURES };

export const SPACINGS = ["compact", "normal", "relaxed"] as const;
export type Spacing = (typeof SPACINGS)[number];

/** Font (§2.1 row 9): Default is Arial; the others are bundled (§5.13). */
export const PAGE_FONTS = [
  "default",
  "sans",
  "serif",
  "mono",
  "legible",
] as const;
export type PageFont = (typeof PAGE_FONTS)[number];

/** Letter spacing (row 11, Q3): Wider is WCAG 1.4.12's 0.12 / 0.16 em. */
export const LETTER_SPACINGS = ["normal", "wide", "wider"] as const;
export type LetterSpacing = (typeof LETTER_SPACINGS)[number];

/** The knobs one style sets. */
export interface PageKnobs {
  size: TextSize;
  width: PageWidth;
  spacing: Spacing;
  font: PageFont;
  letters: LetterSpacing;
}
export type PageKnob = keyof PageKnobs;

/**
 * The page styles (§4.4), named by outcome. Choosing one sets every knob
 * and drops the overrides.
 */
export const PAGE_STYLES = {
  default: {
    size: 16,
    width: "standard",
    spacing: "normal",
    font: "default",
    letters: "normal",
  },
  comfortable: {
    size: 18,
    width: "narrow",
    spacing: "relaxed",
    font: "serif",
    letters: "normal",
  },
  compact: {
    size: 14,
    width: "wide",
    spacing: "compact",
    font: "sans",
    letters: "normal",
  },
  legible: {
    size: 20,
    width: "narrow",
    spacing: "relaxed",
    font: "legible",
    letters: "wider",
  },
} as const satisfies Record<string, PageKnobs>;
export type PageStyleId = keyof typeof PAGE_STYLES;
export const PAGE_STYLE_IDS = Object.keys(PAGE_STYLES) as PageStyleId[];

/**
 * The stored page slot: a style plus only the knobs that differ from it.
 * "Custom" is derived (any override); a future build can retune a style
 * without rewriting anyone's storage.
 */
export type PageSlot = { style: PageStyleId } & Partial<PageKnobs>;

/**
 * What a document looks like. `classic` is the sandbox's previous look,
 * shown only under the `classic-kept` marker (§5.6). It is never stored as
 * a page slot and never a fifth style: the first change leaves it for
 * Default.
 */
export type PageState = PageSlot | { style: "classic" };

export const CONTRASTS = ["system", "more"] as const;
export type Contrast = (typeof CONTRASTS)[number];
export const MOTIONS = ["system", "reduce"] as const;
export type Motion = (typeof MOTIONS)[number];
export interface A11yPrefs {
  contrast: Contrast;
  motion: Motion;
}

/**
 * Smart chips' colour (search-linking §4.2a C10): one per device, Blue by
 * default. No purple or indigo (house rule). Only libraries have chips.
 */
export const CHIP_COLORS = [
  "neutral",
  "blue",
  "green",
  "amber",
  "rose",
  "teal",
] as const;
export type ChipColor = (typeof CHIP_COLORS)[number];

/** Everything the web applies, after storage, fallbacks and the kill switch. */
export interface WebPrefs {
  page: PageState;
  a11y: A11yPrefs;
  spellcheck: boolean;
  smartQuotes: boolean;
  rememberPlace: boolean;
  chipColor: ChipColor;
}

export const BOOLEAN_PREFS = [
  "spellcheck",
  "smartQuotes",
  "rememberPlace",
] as const;
export type BooleanPref = (typeof BOOLEAN_PREFS)[number];

export const PREF_DEFAULTS: Omit<WebPrefs, "page"> = {
  a11y: { contrast: "system", motion: "system" },
  spellcheck: true,
  smartQuotes: true,
  rememberPlace: true,
  chipColor: "blue",
};

/** `tinydocy-ui` slots this module owns (each listed in `CHOICE_SLOTS`). */
export const PREF_SLOTS = [
  "page",
  "a11y",
  ...BOOLEAN_PREFS,
  "chipColor",
] as const;

/** Every `<html>` attribute the boot script and `applyPrefs` manage. */
export const PREF_ATTRIBUTES = [
  "data-page-style",
  "data-text-size",
  "data-page-width",
  "data-spacing",
  "data-page-font",
  "data-letters",
  "data-contrast",
  "data-motion",
  "data-smart-quotes",
  "spellcheck",
  "data-chip-color",
  "data-prefs",
] as const;
export type PrefAttributes = Partial<
  Record<(typeof PREF_ATTRIBUTES)[number], string>
>;

export { CARD_PADDING_REM, CLASSIC_CARD_PX, OUTLINE_DOCK_EXTRA_PX };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf =
  <T>(list: readonly T[]) =>
  (value: unknown): value is T =>
    list.includes(value as T);

export const isTextSize = oneOf(TEXT_SIZES);
export const isPageWidth = oneOf(PAGE_WIDTHS);
export const isSpacing = oneOf(SPACINGS);
export const isPageFont = oneOf(PAGE_FONTS);
export const isLetterSpacing = oneOf(LETTER_SPACINGS);
export const isPageStyleId = oneOf(PAGE_STYLE_IDS);
export const isChipColor = oneOf(CHIP_COLORS);
const isContrast = oneOf(CONTRASTS);
const isMotion = oneOf(MOTIONS);
const isLookMarker = oneOf(LOOK_MARKERS);
const isThemePreference = oneOf(THEME_PREFERENCES);

const KNOB_CHECKS: { [K in PageKnob]: (value: unknown) => boolean } = {
  size: isTextSize,
  width: isPageWidth,
  spacing: isSpacing,
  font: isPageFont,
  letters: isLetterSpacing,
};
const KNOBS = Object.keys(KNOB_CHECKS) as PageKnob[];

/** A stored page slot, or null when its style is unknown. Bad knobs drop. */
export function parsePageSlot(value: unknown): PageSlot | null {
  if (!isRecord(value) || !isPageStyleId(value.style)) return null;
  const slot: Record<string, unknown> = { style: value.style };
  for (const knob of KNOBS) {
    if (KNOB_CHECKS[knob](value[knob])) slot[knob] = value[knob];
  }
  return slot as PageSlot;
}

/** Each field checked on its own; anything invalid reads its default. */
export function parseA11y(value: unknown): A11yPrefs {
  const record = isRecord(value) ? value : {};
  return {
    contrast: isContrast(record.contrast)
      ? record.contrast
      : PREF_DEFAULTS.a11y.contrast,
    motion: isMotion(record.motion) ? record.motion : PREF_DEFAULTS.a11y.motion,
  };
}

/** The `last` values of a `tinydocy-ui` payload (own properties only). */
export function parseUiSlots(raw: string | null): Record<string, unknown> {
  if (!raw || raw.length > MAX_UI_PAYLOAD_CHARS) return {};
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRecord(payload) || payload.v !== PREFS_VERSION) return {};
  if (!isRecord(payload.slots)) return {};
  const values: Record<string, unknown> = {};
  for (const slot of PREF_SLOTS) {
    const entry = Object.hasOwn(payload.slots, slot)
      ? payload.slots[slot]
      : undefined;
    if (isRecord(entry) && Object.hasOwn(entry, "last")) {
      values[slot] = entry.last;
    }
  }
  return values;
}

/** §5.6: only a browser that kept the previous look falls back to it. */
export function fallbackPage(marker: LookMarker): PageState {
  return marker === KEPT_CLASSIC_MARKER
    ? { style: "classic" }
    : { style: "default" };
}

/** The knobs in effect, or null in `classic`. */
export function effectivePage(page: PageState): PageKnobs | null {
  if (page.style === "classic") return null;
  const { style, ...overrides } = page;
  return { ...PAGE_STYLES[style], ...overrides };
}

/**
 * The slot after one knob changes. Leaving `classic` starts from Default;
 * a value equal to the style's own drops the override.
 */
export function withKnob<K extends PageKnob>(
  page: PageState,
  knob: K,
  value: PageKnobs[K],
): PageSlot {
  const { style, ...knobs }: PageSlot =
    page.style === "classic" ? { style: "default" } : page;
  const overrides: Partial<PageKnobs> = knobs;
  if (PAGE_STYLES[style][knob] === value) delete overrides[knob];
  else overrides[knob] = value;
  return { style, ...overrides };
}

/** The next ladder step up or down; `classic` steps from 15 (to 16 or 14). */
export function stepTextSize(page: PageState, direction: 1 | -1): TextSize {
  const current = effectivePage(page)?.size ?? CLASSIC_TEXT_SIZE;
  const steps = direction > 0 ? TEXT_SIZES : [...TEXT_SIZES].reverse();
  return (
    steps.find((size) => (direction > 0 ? size > current : size < current)) ??
    steps[steps.length - 1]
  );
}

/** The OS asks for more contrast (forced colours replace colours anyway). */
export const SYSTEM_CONTRAST_QUERY =
  "(prefers-contrast: more) and (forced-colors: none)";

/**
 * The `<html>` attributes for these preferences (absent = not set).
 * `data-contrast="more"` is the effective setting: the web override, or
 * the OS setting outside `classic` (which keeps the previous look exactly).
 */
export function prefsAttributes(
  prefs: WebPrefs,
  { systemContrast = false }: { systemContrast?: boolean } = {},
): PrefAttributes {
  const { page } = prefs;
  const attributes: PrefAttributes = { "data-page-style": page.style };
  const knobs = changedKnobs(page);
  if (knobs.size !== undefined)
    attributes["data-text-size"] = String(knobs.size);
  if (knobs.width !== undefined) attributes["data-page-width"] = knobs.width;
  if (knobs.spacing !== undefined) attributes["data-spacing"] = knobs.spacing;
  if (knobs.font !== undefined) attributes["data-page-font"] = knobs.font;
  if (knobs.letters !== undefined) attributes["data-letters"] = knobs.letters;
  if (
    prefs.a11y.contrast === "more" ||
    (systemContrast && page.style !== "classic")
  ) {
    attributes["data-contrast"] = "more";
  }
  if (prefs.a11y.motion === "reduce") attributes["data-motion"] = "reduce";
  if (!prefs.smartQuotes) attributes["data-smart-quotes"] = "off";
  if (!prefs.spellcheck) attributes.spellcheck = "false";
  // No attribute means Blue, the default (C10).
  if (prefs.chipColor !== "blue") {
    attributes["data-chip-color"] = prefs.chipColor;
  }
  attributes["data-prefs"] = "1";
  return attributes;
}

/**
 * The card's knob variables, written inline on `<html>` by the boot script
 * and `applyPrefs`: the first paint needs them for the card and the
 * skeleton, and an inline value costs the first load no stylesheet.
 */
export const PAGE_PROPERTIES = ["--page-size", "--page-measure"] as const;
export type PageProperties = Partial<
  Record<(typeof PAGE_PROPERTIES)[number], string>
>;

/**
 * The knobs in effect that differ from Default's (none in `classic`): what
 * the attributes and inline variables carry. CSS's own values are
 * Default's, so a style needs no rules of its own, and Default with no
 * overrides writes nothing (the parity table's original rows).
 */
export function changedKnobs(page: PageState): Partial<PageKnobs> {
  const knobs = effectivePage(page);
  if (!knobs) return {};
  const changed: Record<string, unknown> = {};
  for (const knob of KNOBS) {
    if (knobs[knob] !== PAGE_STYLES.default[knob]) changed[knob] = knobs[knob];
  }
  return changed as Partial<PageKnobs>;
}

/** The inline knob variables of a page (none in `classic` or Default). */
export function pageProperties(page: PageState): PageProperties {
  const properties: PageProperties = {};
  const knobs = changedKnobs(page);
  if (knobs.size !== undefined) {
    properties["--page-size"] = `${knobs.size / 16}rem`;
  }
  if (knobs.width !== undefined) {
    properties["--page-measure"] = String(
      PAGE_MEASURES[knobs.width] ?? FULL_CARD_MEASURE,
    );
  }
  return properties;
}

/** The page card's width in CSS px (`page-metrics.ts`); null for Full. */
export function cardWidthPx(page: PageState, rootPx = 16): number | null {
  return cardWidthFor(effectivePage(page), rootPx);
}

/** The narrowest main area that docks the outline; Full never docks. */
export function outlineDockMinPx(page: PageState, rootPx = 16): number {
  return dockMinPxFor(effectivePage(page), rootPx);
}

/** What the boot script reads, taken in one snapshot before any write. */
export interface BootStorage {
  keys: readonly string[];
  theme: string | null;
  ui: string | null;
  look: string | null;
}

export interface BootInput {
  /** Null when storage is blocked. */
  storage: BootStorage | null;
  /** `NEXT_PUBLIC_REMEMBER_CHOICES !== "0"`. */
  remember: boolean;
  /** `(prefers-color-scheme: dark)` matches. */
  systemDark: boolean;
  /** `SYSTEM_CONTRAST_QUERY` matches. */
  systemContrast?: boolean;
}

export interface BootResult {
  theme: ThemePreference;
  dark: boolean;
  prefs: WebPrefs;
  attributes: PrefAttributes;
  /** Inline `<html>` style: the card's knob variables. */
  properties: PageProperties;
  /** The only boot-time writes (§5.6), made in the same task. */
  writes: Partial<Record<string, string>>;
}

/**
 * Everything the boot script decides, as data (§5.3, §5.6). The inline
 * string in `boot-script.ts` must produce exactly this; the parity test
 * runs both over the same table.
 * - The theme is decided from one snapshot, so a new visitor's own theme
 *   write never makes them look like a returning one.
 * - The page falls back to Default unless the marker is `classic-kept`.
 *   Any other marker (missing, or the `classic` older builds wrote) is
 *   rewritten to `new`, so an older build serving this browser after a
 *   rollback shows the new look too.
 * - Blocked storage follows the OS theme and shows Default.
 * - The kill switch shows Default every load and ignores the slots and
 *   the marker.
 */
export function resolveBoot({
  storage,
  remember,
  systemDark,
  systemContrast = false,
}: BootInput): BootResult {
  const writes: BootResult["writes"] = {};
  let theme: ThemePreference = "system";
  let marker: LookMarker = "new";
  let slots: Record<string, unknown> = {};
  if (storage) {
    if (isThemePreference(storage.theme)) theme = storage.theme;
    else {
      const used = storage.keys.some(
        (key) => key !== THEME_STORAGE_KEY && key.startsWith(LEGACY_KEY_PREFIX),
      );
      theme = used ? "light" : "system";
      writes[THEME_STORAGE_KEY] = theme;
    }
    if (isLookMarker(storage.look)) marker = storage.look;
    else if (remember) writes[LOOK_STORAGE_KEY] = marker;
    if (remember) slots = parseUiSlots(storage.ui);
  }
  const prefs = parsePrefs(slots, remember ? marker : "new");
  // The kill switch forces the continue position off, as before (C10).
  if (!remember) prefs.rememberPlace = false;
  return {
    theme,
    dark: theme === "dark" || (theme === "system" && systemDark),
    prefs,
    attributes: prefsAttributes(prefs, { systemContrast }),
    properties: pageProperties(prefs.page),
    writes,
  };
}

/**
 * The one validator for stored preference values, shared by every store:
 * the web store passes the `tinydocy-ui` slots' `last` values, and desktop
 * main will pass its `meta('prefs')` JSON (the same fields at the top
 * level, beside `v`; a newer `v` is read field by field, `keys.ts`).
 * Unknown fields are ignored; an invalid value reads
 * its default; a missing page falls back by the look marker (desktop and
 * the library are new installs, so `new`).
 */
export function parsePrefs(
  record: unknown,
  marker: LookMarker = "new",
): WebPrefs {
  const values: Record<string, unknown> = isRecord(record) ? record : {};
  const bool = (name: BooleanPref) =>
    typeof values[name] === "boolean"
      ? (values[name] as boolean)
      : PREF_DEFAULTS[name];
  return {
    page: parsePageSlot(values.page) ?? fallbackPage(marker),
    a11y: parseA11y(values.a11y),
    spellcheck: bool("spellcheck"),
    smartQuotes: bool("smartQuotes"),
    rememberPlace: bool("rememberPlace"),
    chipColor: isChipColor(values.chipColor)
      ? values.chipColor
      : PREF_DEFAULTS.chipColor,
  };
}
