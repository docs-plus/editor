/**
 * The window's side of the native chrome (P2.9a; UX §2.1, §2.3, §2.4;
 * preferences design §4.5): what the menu's items do here, what the menu
 * shows (`app.menuState`), and ⌘ / Ctrl + wheel stepping the document's
 * Text size. `DesktopShell` gets a {@link WindowChrome} from the composition
 * root, so this file never imports the bridge (architecture §3.3).
 *
 * Every page choice goes through the prefs store's write path
 * (`lib/prefs/page-choices.ts`), as the Page popover's do; the editor's own
 * actions (Undo, Redo, the outline, Simplified toolbar) run through the
 * action registry against the editor found in the DOM, so this module adds
 * nothing to the editor chunk.
 */
import type { Editor, TiptapEditorHTMLElement } from "@tiptap/core";

import { openShortcutSheet } from "@/components/shortcut-sheet/open-shortcut-sheet";
import type {
  MenuIntent,
  MenuPageFont,
  MenuPageWidth,
  MenuState,
} from "@/desktop/shared/menu-intents";
import { announce } from "@/lib/announce";
import { choosePageKnob, stepPageTextSize } from "@/lib/prefs/page-choices";
import { isReadingMode, setReadingMode } from "@/lib/prefs/reading-mode";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import {
  CLASSIC_TEXT_SIZE,
  effectivePage,
  PAGE_STYLES,
  TEXT_SIZES,
} from "@/lib/prefs/schema";
import { getPrefs, setBooleanPref } from "@/lib/prefs/store-web";
import {
  OUTLINE_OPEN_CHOICE,
  readChoice,
  rememberChoice,
  TOOLBAR_DENSITY_CHOICE,
} from "@/lib/remembered-choice";

export type ChromePlatform = "darwin" | "win32" | "linux";

/** What the composition root hands the shell (built over the bridge). */
export interface WindowChrome {
  platform: ChromePlatform;
  onMenuIntent(listener: (intent: MenuIntent) => void): () => void;
  onFullScreen(listener: (fullScreen: boolean) => void): () => void;
  reportMenuState(state: MenuState): void;
  /** Opens Settings (⌘,), or brings it forward. */
  openSettings(): void;
  /** Windows: pops the application menu at a point in the window. */
  popupMenu(x: number, y: number): void;
}

/** The shell's own part of an intent: the library and the sidebar. */
export interface ShellIntents {
  newDocument(): void;
  quickOpen(): void;
  /** File › Import… (P2.8b's picker, into the folder on screen). */
  importFiles(): void;
  toggleSidebar(): void;
  /** Document › Reset Playground… (OB1): asks first. */
  resetPlayground?(): void;
  /** File › New from Template…, Manage Templates… (TM1). */
  newFromTemplate?(): void;
  manageTemplates?(): void;
  /** Document › Save as Template… (TM1). */
  saveAsTemplate?(): void;
}

/** The document's editor, found as Find finds it (no editor-chunk import). */
export function documentEditor(): Editor | null {
  const dom = document.querySelector<TiptapEditorHTMLElement>(
    ".document-editor-content .ProseMirror",
  );
  const editor = dom?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

/** Runs a registry action on the document's editor; false without one. */
async function runEditorAction(id: string): Promise<boolean> {
  const editor = documentEditor();
  if (!editor) return false;
  const [{ editorActions }, { runAction }] = await Promise.all([
    import("@/lib/editor-actions"),
    import("@/lib/editor-actions/registry"),
  ]);
  const action = editorActions.get(id);
  return action ? runAction(editor, action) : false;
}

/** The text size the stepper shows: the style's, or 15 px in `classic`. */
export function currentTextSize(): number {
  return effectivePage(getPrefs().page)?.size ?? CLASSIC_TEXT_SIZE;
}

/** ⌘+ feedback (preferences §4.6): "Text size 18 px", or the limit. */
function announceTextSize(before: number): void {
  const after = currentTextSize();
  if (after === before)
    announce(
      after >= TEXT_SIZES[TEXT_SIZES.length - 1]
        ? "Largest text size"
        : "Smallest text size",
    );
  else announce(`Text size ${after} px`);
}

export function stepTextSize(direction: 1 | -1): void {
  const before = currentTextSize();
  stepPageTextSize(direction);
  announceTextSize(before);
}

/** ⌘0: the style's own size (drops the override). Nothing in `classic`. */
export function resetTextSize(): void {
  const page = getPrefs().page;
  if (page.style === "classic") return;
  const before = currentTextSize();
  choosePageKnob("size", PAGE_STYLES[page.style].size);
  if (currentTextSize() !== before) announceTextSize(before);
}

function toggleSimpleToolbar(): void {
  // Without a document there is no editor to run the action on; the
  // choice is the same one the action flips.
  void runEditorAction("view.simpleToolbar").then((ran) => {
    if (ran) return;
    const next =
      readChoice(TOOLBAR_DENSITY_CHOICE).last === "simple" ? "full" : "simple";
    rememberChoice(TOOLBAR_DENSITY_CHOICE, next);
  });
}

/**
 * A text field of the page's own (Find, a rename, Quick Open), not the
 * document: Edit › Undo and Redo act on it, as its keys do.
 */
export function isOwnTextField(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.closest(".ProseMirror")) return false;
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element.isContentEditable
  );
}

/** Undo or Redo: the focused field's own, else the document's (Yjs). */
function runHistory(which: "undo" | "redo"): void {
  if (isOwnTextField(document.activeElement)) {
    document.execCommand(which);
    return;
  }
  void runEditorAction(`history.${which}`);
}

/** Runs one menu intent in this window. */
export function runMenuIntent(intent: MenuIntent, shell: ShellIntents): void {
  startPrefsRuntime();
  switch (intent) {
    case "doc.new":
      shell.newDocument();
      break;
    case "quickOpen":
      shell.quickOpen();
      break;
    case "import":
      shell.importFiles();
      break;
    case "edit.undo":
      runHistory("undo");
      break;
    case "edit.redo":
      runHistory("redo");
      break;
    case "spellcheck.toggle":
      setBooleanPref("spellcheck", !getPrefs().spellcheck);
      break;
    case "sidebar.toggle":
      shell.toggleSidebar();
      break;
    case "outline.toggle":
      void runEditorAction("view.outline");
      break;
    case "toolbar.simple.toggle":
      toggleSimpleToolbar();
      break;
    case "page.width.narrow":
    case "page.width.standard":
    case "page.width.wide":
    case "page.width.full":
      choosePageKnob(
        "width",
        intent.slice("page.width.".length) as MenuPageWidth,
      );
      break;
    case "page.font.default":
    case "page.font.sans":
    case "page.font.serif":
    case "page.font.mono":
    case "page.font.legible":
      choosePageKnob("font", intent.slice("page.font.".length) as MenuPageFont);
      break;
    case "text.larger":
      stepTextSize(1);
      break;
    case "text.smaller":
      stepTextSize(-1);
      break;
    case "text.reset":
      resetTextSize();
      break;
    case "reading.toggle":
      setReadingMode(!isReadingMode());
      break;
    case "playground.reset":
      shell.resetPlayground?.();
      break;
    case "shortcuts.open":
      openShortcutSheet();
      break;
    case "template.new":
      shell.newFromTemplate?.();
      break;
    case "template.manage":
      shell.manageTemplates?.();
      break;
    case "template.save":
      shell.saveAsTemplate?.();
      break;
  }
}

/** The shell's part of the menu state. */
export interface ShellMenuState {
  hasDoc: boolean;
  sidebar: boolean;
  /** File › Import… works in this window. */
  canImport?: boolean;
  /** The window shows the Playground (Document › Reset Playground…). */
  playground?: boolean;
  /** Document › Save as Template… applies (TM1). */
  canSaveTemplate?: boolean;
}

/** What the menu shows for this window now. */
export function menuStateOf(shell: ShellMenuState): MenuState {
  const prefs = getPrefs();
  const page = effectivePage(prefs.page);
  return {
    hasDoc: shell.hasDoc,
    hasSidebar: true,
    sidebar: shell.sidebar,
    canImport: shell.canImport === true,
    playground: shell.playground === true,
    canSaveTemplate: shell.canSaveTemplate === true,
    outline: readChoice(OUTLINE_OPEN_CHOICE).last,
    simpleToolbar: readChoice(TOOLBAR_DENSITY_CHOICE).last === "simple",
    readingMode: isReadingMode(),
    spellcheck: prefs.spellcheck,
    ...(page ? { pageWidth: page.width, pageFont: page.font } : {}),
    textSize: page?.size ?? CLASSIC_TEXT_SIZE,
    minTextSize: TEXT_SIZES[0],
    maxTextSize: TEXT_SIZES[TEXT_SIZES.length - 1],
  };
}

/** One Text size step per this many ms of wheel or pinch (preferences C2). */
export const WHEEL_STEP_MS = 150;

/**
 * ⌘ / Ctrl + wheel and trackpad pinch (a wheel event with `ctrlKey`) step
 * Text size, never page zoom (UX §2.3). Returns the stop.
 */
export function installWheelTextSize(
  now: () => number = () => performance.now(),
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    const time = now();
    if (time - last < WHEEL_STEP_MS) return;
    last = time;
    startPrefsRuntime();
    stepTextSize(event.deltaY < 0 ? 1 : -1);
  };
  window.addEventListener("wheel", onWheel, { passive: false });
  return () => window.removeEventListener("wheel", onWheel);
}

/** ⌘, / Ctrl+, (UX Q2). */
export function isSettingsKey(event: KeyboardEvent, mac: boolean): boolean {
  const primary = mac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return (
    primary &&
    !event.shiftKey &&
    !event.altKey &&
    (event.key === "," || event.code === "Comma")
  );
}

/**
 * ⌘, opens Settings on desktop (UX §4.6, decision Q2), so the window takes
 * it before the editor's Subscript (`Mod-,`) does. Returns the stop.
 */
export function installSettingsKey(open: () => void, mac: boolean): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isSettingsKey(event, mac)) return;
    event.preventDefault();
    event.stopPropagation();
    open();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}

/** Windows: Alt pressed and released alone, or F10, opens the menu (UX §2.1). */
export function installMenuKeys(open: () => void): () => void {
  let altAlone = false;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "F10" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      altAlone = false;
      open();
      return;
    }
    // AltGr arrives as Ctrl+Alt (or "AltGraph") and must not open it.
    altAlone =
      event.key === "Alt" && !event.ctrlKey && !event.metaKey && !event.repeat;
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Alt" && altAlone) {
      event.preventDefault();
      open();
    }
    altAlone = false;
  };
  const reset = () => {
    altAlone = false;
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("pointerdown", reset, true);
  window.addEventListener("blur", reset);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("pointerdown", reset, true);
    window.removeEventListener("blur", reset);
  };
}

/** The window title: "Q4 plan" on macOS, "Q4 plan – TinyDocy" elsewhere (UX §2.1). */
export function windowTitle(title: string, platform: ChromePlatform): string {
  const name = title.trim() || "Untitled";
  return platform === "darwin" ? name : `${name} – TinyDocy`;
}
