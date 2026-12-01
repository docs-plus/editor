/**
 * Menu intents (UX design §2.4, preferences design §4.5): what a native menu
 * item asks the focused window to do. Main sends one as `app.menuIntent`;
 * the renderer runs it (`components/desktop/menu-intents.ts`). Items main
 * can do alone (New Window, Full Screen, the roles) never become intents.
 *
 * `MenuState` is what the focused window tells main through `app.menuState`
 * so check marks, radio items and enablement match it.
 *
 * No runtime imports (desktop/shared rule, architecture §3.3).
 */

export const PAGE_WIDTH_INTENTS = [
  "page.width.narrow",
  "page.width.standard",
  "page.width.wide",
  "page.width.full",
] as const;

/** View › Font ▸ (preferences §4.5), as `PAGE_FONTS` in `lib/prefs/schema.ts`. */
export const PAGE_FONT_INTENTS = [
  "page.font.default",
  "page.font.sans",
  "page.font.serif",
  "page.font.mono",
  "page.font.legible",
] as const;

/** File › Send a Copy ▸, in menu order (`share` is macOS only). */
export const SEND_COPY_INTENTS = [
  "sendCopy.md",
  "sendCopy.html",
  "sendCopy.tinydoc",
  "sendCopy.copyMarkdown",
  "sendCopy.share",
] as const;

export const MENU_INTENTS = [
  // File
  "doc.new",
  "quickOpen",
  "import",
  "openLink",
  // File › Import Folder… (IM2; Windows and Linux)
  "importFolder",
  // Edit (Yjs-aware undo, never the `undo` role: S1)
  "edit.undo",
  "edit.redo",
  "spellcheck.toggle",
  // View
  "sidebar.toggle",
  "outline.toggle",
  "toolbar.simple.toggle",
  ...PAGE_WIDTH_INTENTS,
  ...PAGE_FONT_INTENTS,
  "text.larger",
  "text.smaller",
  "text.reset",
  "reading.toggle",
  // File › Version History… (P4.8)
  "doc.versions",
  // File › Send a Copy ▸ and Print… (P2.8+, details spec §8.1): the
  // same actions as the document's ⋯ › Send a Copy ▸.
  ...SEND_COPY_INTENTS,
  "doc.print",
  // Document (OB1)
  "playground.reset",
  // Help (OB2)
  "shortcuts.open",
  // Templates (TM1)
  "template.new",
  "template.manage",
  "template.save",
] as const;

export type MenuIntent = (typeof MENU_INTENTS)[number];

export const MENU_PAGE_WIDTHS = ["narrow", "standard", "wide", "full"] as const;
export type MenuPageWidth = (typeof MENU_PAGE_WIDTHS)[number];

export const MENU_PAGE_FONTS = [
  "default",
  "sans",
  "serif",
  "mono",
  "legible",
] as const;
export type MenuPageFont = (typeof MENU_PAGE_FONTS)[number];

/** The focused window's state the menu mirrors. Every field is optional. */
export type MenuState = {
  /** A document is open in the window (enables Undo, Close, View › Page). */
  hasDoc?: boolean;
  /** The library sidebar exists in this window (enables its toggle). */
  hasSidebar?: boolean;
  sidebar?: boolean;
  outline?: boolean;
  simpleToolbar?: boolean;
  readingMode?: boolean;
  spellcheck?: boolean;
  /** Import exists in this build (P2.8 sets it); until then it is disabled. */
  canImport?: boolean;
  /** The window can export the document it shows (File › Send a Copy ▸). */
  canExport?: boolean;
  /** The window shows the Playground: Document › Reset Playground… (OB1). */
  playground?: boolean;
  /** A document (not the Playground or a template) is shown (TM1). */
  canSaveTemplate?: boolean;
  /** The width the Page Width radios show; absent in `classic` (none checked). */
  pageWidth?: MenuPageWidth;
  /** The font the Font radios show; absent in `classic` (none checked). */
  pageFont?: MenuPageFont;
  /** Text size in px, for the limits of Larger and Smaller. */
  textSize?: number;
  /** The text-size ladder's ends (`TEXT_SIZES` in `lib/prefs/schema.ts`). */
  minTextSize?: number;
  maxTextSize?: number;
};

export function isPageWidthIntent(
  intent: MenuIntent,
): intent is (typeof PAGE_WIDTH_INTENTS)[number] {
  return (PAGE_WIDTH_INTENTS as readonly string[]).includes(intent);
}
