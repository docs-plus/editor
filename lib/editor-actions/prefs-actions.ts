import type { Editor } from "@tiptap/core";

import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  SETTINGS_PANES,
  type SettingsPane,
} from "@/desktop/shared/prefs-contract";
import { announce } from "@/lib/announce";
import type {
  ActionOption,
  AnyAction,
  Enabled,
} from "@/lib/editor-actions/types";
import { emitUiIntent } from "@/lib/editor-actions/ui-intents";
import {
  FONT_LABELS,
  FONT_ORDER,
  LETTER_LABELS,
  PAGE_LOAD_FAILED,
  SPACING_LABELS,
  STYLE_COPY,
  WIDTH_LABELS,
  WIDTH_ORDER,
} from "@/lib/prefs/page-copy";
import type { BooleanPref, PageKnob, PageKnobs } from "@/lib/prefs/schema";
import {
  isWebSettingsPane,
  SETTINGS_LOAD_FAILED,
  WEB_PANE_LABELS,
  WEB_SETTINGS_PANES,
  webSettingsOn,
} from "@/lib/prefs/web-settings-panes";
import {
  readThemePreference,
  setTheme,
  THEME_PREFERENCES,
  type ThemePreference,
} from "@/lib/theme";
import { closingSurface } from "@/lib/when-gone";

/**
 * The palette's preferences (preferences design §4.5): every page and view
 * preference as an action, so the palette reaches each one. Prefix
 * `prefs.`. A lazy module the palette chunk imports and lists after the
 * registry's actions; never in `core/` or the editor chunk, and the editor
 * never imports `lib/prefs`. Each `run()` writes through the prefs store
 * (or the theme store, or main on desktop) and changes nothing in the
 * document, so every action is `mutates: false` and runs in a read-only
 * document and in reading mode too.
 *
 * The store, schema and page write path come from `lib/prefs/prefs-api.ts`,
 * the module `PageFrame` loads on idle, so the palette chunk carries none
 * of them (contract A7's 20 KB gz) and they are usually loaded already.
 *
 * Already in the registry, so not repeated here: Toggle outline
 * (`view.outline`), Switch theme (`view.theme`) and Simplified toolbar
 * (`view.simpleToolbar`).
 */

type PrefsApi = typeof import("@/lib/prefs/prefs-api");

const DESKTOP = process.env.NEXT_PUBLIC_APP_TARGET === "desktop";
/** `NEXT_PUBLIC_REMEMBER_CHOICES`: 0 keeps every choice for this tab only. */
const REMEMBER = process.env.NEXT_PUBLIC_REMEMBER_CHOICES !== "0";

const bridge = (): TinydocyBridge | null =>
  (window as { tinydocy?: TinydocyBridge }).tinydocy ?? null;

/** What one preference action declares; the rest is the same for all. */
interface PrefActionSpec {
  id: string;
  label: string;
  keywords?: readonly string[];
  offered?: () => boolean;
  enabled?: () => Enabled;
  isActive?: () => boolean;
  options?: () => readonly ActionOption<unknown>[];
  /** `arg` is unchecked (the palette passes `unknown`): validate it. */
  run(arg: unknown, editor: Editor): boolean;
}

/** Offered everywhere, available in a read-only document: never a doc change. */
function prefAction(spec: PrefActionSpec): AnyAction {
  const { offered, enabled, isActive, options, run, ...rest } = spec;
  return {
    ...rest,
    group: "view",
    contexts: "any",
    mutates: false,
    marksCurrent: true,
    ...(offered ? { offered: () => offered() } : {}),
    enabled: () => enabled?.() ?? true,
    ...(isActive ? { isActive: () => isActive() } : {}),
    ...(options ? { options: () => options() } : {}),
    run: (editor, arg) => run(arg, editor),
  };
}

/** Validates a palette argument against a list of choices. */
const oneOf =
  <T extends string>(choices: readonly T[]) =>
  (value: unknown): value is T =>
    choices.includes(value as T);

/** One row per choice, the one in effect marked current. */
function choiceRows<T extends string>(
  choices: readonly T[],
  labels: Record<T, string>,
  current: T | null,
): ActionOption<unknown>[] {
  return choices.map((value) => ({
    value,
    label: labels[value],
    ...(value === current ? { current: true as const } : {}),
  }));
}

const APPEARANCE_LABELS: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const PANE_LABELS: Record<SettingsPane, string> = {
  general: "General",
  page: "Page",
  writing: "Writing",
  storage: "Storage",
  updates: "Updates",
  about: "About",
};

/** ⋯'s menu button, which the Page popover sits beside when it is shown. */
const MORE_BUTTON = '[data-toolbar-group="more"] [aria-haspopup="menu"]';

function build(prefs: PrefsApi): readonly AnyAction[] {
  const smallest = prefs.TEXT_SIZES[0];
  const largest = prefs.TEXT_SIZES[prefs.TEXT_SIZES.length - 1];

  /** The page's knobs in effect; `classic` has none (15 px, no width). */
  const knobs = (): PageKnobs | null =>
    prefs.effectivePage(prefs.getPrefs().page);
  const textSize = prefs.currentTextSize;

  /** A knob of the page (§2.1 rows 9–11), as one row per value. */
  function knobAction<K extends Exclude<PageKnob, "size">>(
    knob: K,
    id: string,
    label: string,
    choices: readonly PageKnobs[K][],
    labels: Record<PageKnobs[K], string>,
    keywords: readonly string[],
  ): AnyAction {
    const valid = oneOf(choices);
    return prefAction({
      id,
      label,
      keywords,
      options: () => choiceRows(choices, labels, knobs()?.[knob] ?? null),
      run: (value) => {
        if (!valid(value)) return false;
        prefs.choosePageKnob(knob, value);
        return true;
      },
    });
  }

  /** Larger and smaller text (row 6), with the ⌘+ pill (§4.6). */
  function sizeAction(
    id: string,
    label: string,
    direction: 1 | -1,
    limit: string,
  ): AnyAction {
    return prefAction({
      id,
      label,
      keywords: ["text size", "zoom", "font size", "bigger", "smaller"],
      enabled: () => {
        const size = textSize();
        const atLimit = direction > 0 ? size >= largest : size <= smallest;
        return atLimit ? { reason: `${limit}.` } : true;
      },
      run: () => {
        // Its pill, or leaving `classic`'s (with Undo), never both.
        prefs.stepTextSizeWithPill(direction);
        return true;
      },
    });
  }

  /** A switch (rows 3, 4, 13, 14, 16, 18), said on the pill. */
  function toggleAction(
    id: string,
    label: string,
    keywords: readonly string[],
    read: () => boolean,
    write: (on: boolean) => void,
    said: (on: boolean) => string,
    enabled?: () => Enabled,
  ): AnyAction {
    return prefAction({
      id,
      label,
      keywords,
      enabled,
      isActive: read,
      run: () => {
        const on = !read();
        prefs.startPrefsRuntime();
        write(on);
        announce(said(on), { done: true });
        return true;
      },
    });
  }

  const booleanAction = (
    name: BooleanPref,
    label: string,
    keywords: readonly string[],
    said: (on: boolean) => string,
    enabled?: () => Enabled,
  ) =>
    toggleAction(
      `prefs.${name}`,
      label,
      keywords,
      () => prefs.getPrefs()[name],
      (on) => prefs.setBooleanPref(name, on),
      said,
      enabled,
    );

  /**
   * Page settings (§4.3 "Palette"): the Page popover beside ⋯, else
   * (reading mode, the phone bar) the Page sheet. Its own chunk.
   */
  const pageSettings = prefAction({
    id: "prefs.pagePopover",
    label: "Page settings",
    keywords: ["page", "text size", "width", "font", "spacing"],
    run: (_arg, editor) => {
      const anchor = document.querySelector<HTMLElement>(MORE_BUTTON);
      const shown = !!anchor && anchor.getClientRects().length > 0;
      import("@/components/prefs/page-popover/page-host").then(
        ({ openPage }) =>
          openPage(
            anchor && shown
              ? {
                  kind: "popover",
                  anchor,
                  editor,
                  toggleOutline: () =>
                    emitUiIntent(editor, { type: "outline.toggle" }),
                }
              : { kind: "sheet" },
          ),
        () => announce(PAGE_LOAD_FAILED),
      );
      return true;
    },
  });

  /**
   * Appearance (row 1). On desktop main owns it (`nativeTheme`), and a
   * document window may hand it only this one field (`senderMayCall`); the
   * page's own store stays on System there, so no row is marked current.
   */
  const appearance = prefAction({
    id: "prefs.appearance",
    label: "Appearance",
    keywords: ["theme", "dark mode", "light mode", "colour scheme"],
    options: () =>
      choiceRows(
        THEME_PREFERENCES,
        APPEARANCE_LABELS,
        DESKTOP ? null : readThemePreference(),
      ),
    run: (value) => {
      if (!oneOf(THEME_PREFERENCES)(value)) return false;
      const desktop = DESKTOP ? bridge() : null;
      if (desktop) void desktop.invoke("prefs.set", { appearance: value });
      else setTheme(value);
      return true;
    },
  });

  /** Back to the style's own size: drops the size override. */
  const resetSize = prefAction({
    id: "prefs.textSizeReset",
    label: "Reset text size",
    keywords: ["actual size", "text size", "zoom"],
    enabled: () => {
      const page = prefs.getPrefs().page;
      return page.style !== "classic" && "size" in page
        ? true
        : { reason: "The text size is already the style's." };
    },
    run: () => {
      if (prefs.getPrefs().page.style === "classic") return false;
      prefs.resetTextSizeWithPill();
      return true;
    },
  });

  const style = prefAction({
    id: "prefs.pageStyle",
    label: "Page style",
    keywords: ["look", "preset", "reading", "legibility", "dyslexia"],
    options: () => {
      const current = prefs.getPrefs().page.style;
      return prefs.PAGE_STYLE_IDS.map(
        (value): ActionOption<unknown> => ({
          value,
          label: STYLE_COPY[value].label,
          keywords: [STYLE_COPY[value].hint],
          ...(value === current ? { current: true as const } : {}),
        }),
      );
    },
    run: (value) => {
      if (!oneOf(prefs.PAGE_STYLE_IDS)(value)) return false;
      prefs.choosePage({ style: value });
      return true;
    },
  });

  /**
   * Page width (rows 7, 8): this document's on a library host (§4.3
   * "Width semantics"), else the app-wide width.
   */
  const width = prefAction({
    id: "prefs.pageWidth",
    label: "Page width",
    keywords: ["measure", "line length", "narrow", "wide", "full width"],
    options: () =>
      choiceRows(WIDTH_ORDER, WIDTH_LABELS, prefs.shownPageWidth()),
    run: (value) => {
      if (!oneOf(WIDTH_ORDER)(value)) return false;
      prefs.choosePageWidth(value);
      return true;
    },
  });

  /** Default page width (row 7): offered where Page width is the document's. */
  const defaultWidth = prefAction({
    id: "prefs.defaultPageWidth",
    label: "Default page width",
    keywords: ["all documents", "measure", "line length"],
    offered: () => prefs.docWidthTarget() !== null,
    options: () =>
      choiceRows(WIDTH_ORDER, WIDTH_LABELS, prefs.currentPageWidth()),
    run: (value) => {
      if (!oneOf(WIDTH_ORDER)(value)) return false;
      prefs.choosePageKnob("width", value);
      return true;
    },
  });

  /** Increase contrast and Reduce motion (rows 3, 4): web only (Q4). */
  const a11y = DESKTOP
    ? []
    : [
        toggleAction(
          "prefs.contrast",
          "Increase contrast",
          ["high contrast", "accessibility", "borders"],
          () => prefs.getPrefs().a11y.contrast === "more",
          (on) => prefs.setA11y({ contrast: on ? "more" : "system" }),
          (on) =>
            on ? "Increased contrast on" : "Contrast follows your device",
        ),
        toggleAction(
          "prefs.motion",
          "Reduce motion",
          ["animation", "accessibility"],
          () => prefs.getPrefs().a11y.motion === "reduce",
          (on) => prefs.setA11y({ motion: on ? "reduce" : "system" }),
          (on) => (on ? "Reduced motion on" : "Motion follows your device"),
        ),
      ];

  /**
   * Settings and its panes: the desktop Settings window through main, the
   * web dialog (W13) from its lazy chunk once the palette has closed. The
   * web dialog lands dark (`NEXT_PUBLIC_WEB_SETTINGS`): a production build
   * without it drops the import.
   */
  const loadWebSettings =
    process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
    process.env.NODE_ENV !== "production"
      ? () => import("@/components/settings/web/settings-host")
      : null;
  const settings = prefAction({
    id: "prefs.settings",
    label: "Settings",
    keywords: ["preferences", "options"],
    offered: () =>
      DESKTOP ? bridge() !== null : loadWebSettings !== null && webSettingsOn(),
    options: () =>
      DESKTOP
        ? SETTINGS_PANES.map((pane) => ({
            value: pane,
            label: `Settings: ${PANE_LABELS[pane]}`,
          }))
        : WEB_SETTINGS_PANES.map((pane) => ({
            value: pane,
            label: `Settings: ${WEB_PANE_LABELS[pane]}`,
          })),
    run: (pane) => {
      if (!DESKTOP) {
        if (!loadWebSettings || !webSettingsOn() || !isWebSettingsPane(pane))
          return false;
        const closing = closingSurface();
        loadWebSettings().then(
          ({ openSettings }) => openSettings(pane, closing),
          () => announce(SETTINGS_LOAD_FAILED),
        );
        return true;
      }
      const desktop = bridge();
      if (!desktop || !oneOf(SETTINGS_PANES)(pane)) return false;
      void desktop.invoke("settings.open", { pane });
      return true;
    },
  });

  return [
    pageSettings,
    appearance,
    sizeAction("prefs.textLarger", "Larger text", 1, "Largest text size"),
    sizeAction("prefs.textSmaller", "Smaller text", -1, "Smallest text size"),
    resetSize,
    style,
    width,
    defaultWidth,
    knobAction("font", "prefs.font", "Font", FONT_ORDER, FONT_LABELS, [
      "typeface",
      "serif",
      "sans",
      "mono",
      "legible",
    ]),
    knobAction(
      "spacing",
      "prefs.spacing",
      "Spacing",
      prefs.SPACINGS,
      SPACING_LABELS,
      ["line height", "line spacing", "paragraph spacing"],
    ),
    knobAction(
      "letters",
      "prefs.letters",
      "Letter spacing",
      prefs.LETTER_SPACINGS,
      LETTER_LABELS,
      ["tracking", "word spacing", "dyslexia"],
    ),
    toggleAction(
      "prefs.readingMode",
      "Reading mode",
      ["read only", "focus", "view only"],
      prefs.isReadingMode,
      prefs.setReadingMode,
      (on) => (on ? "Reading mode on" : "Reading mode off"),
    ),
    booleanAction(
      "spellcheck",
      "Check spelling while typing",
      ["spellcheck", "spelling", "dictionary"],
      (on) => (on ? "Spelling check on" : "Spelling check off"),
    ),
    booleanAction(
      "smartQuotes",
      "Smart quotes and dashes",
      ["typography", "curly quotes", "em dash"],
      (on) => (on ? "Smart quotes on" : "Smart quotes off"),
    ),
    booleanAction(
      "rememberPlace",
      "Remember my place in each document",
      ["continue", "resume", "last position"],
      (on) =>
        on
          ? "Documents now open where you left off"
          : "Places forgotten. Documents now open at the top.",
      () => REMEMBER || { reason: "Remembering choices is turned off." },
    ),
    ...a11y,
    settings,
  ];
}

let loading: Promise<readonly AnyAction[]> | null = null;

/**
 * The prefs actions, once `prefs-api.ts` is loaded (usually already, by
 * `PageFrame`). A failed load is forgotten, so the next open tries again.
 */
export function loadPrefsActions(): Promise<readonly AnyAction[]> {
  loading ??= import("@/lib/prefs/prefs-api").then(build, (error) => {
    loading = null;
    throw error;
  });
  return loading;
}
