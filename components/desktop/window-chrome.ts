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
import type { BackupHealth, ExportStatus } from "@/desktop/shared/ipc-contract";
import type {
  MenuIntent,
  MenuPageFont,
  MenuPageWidth,
  MenuState,
} from "@/desktop/shared/menu-intents";
import type { SendCopyKind } from "@/lib/platform/send-copy";
import {
  choosePageKnob,
  choosePageWidth,
  resetTextSizeWithPill,
  shownPageWidth,
  stepTextSizeWithPill,
} from "@/lib/prefs/page-choices";
import { isReadingMode, setReadingMode } from "@/lib/prefs/reading-mode";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import {
  CLASSIC_TEXT_SIZE,
  effectivePage,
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
  /** Opens Settings (⌘,), or brings it forward, on a pane if one is named. */
  openSettings(pane?: "storage"): void;
  /**
   * The backups' app health now and whenever it changes (plan §5.5
   * "Backups failing"); null while backups are fine. Returns unsubscribe.
   */
  onBackupHealth?(listener: (health: BackupHealth | null) => void): () => void;
  /** Main picked this window for the once-a-day "Backups aren't being written" pill. */
  onBackupsPill?(listener: () => void): () => void;
  /** A pill main asks this window to show (the reinstall restore's result). */
  onNotice?(listener: (message: string, done: boolean) => void): () => void;
  /** File › Export All… from this window: its progress, then its result. */
  onExportProgress?(listener: (status: ExportStatus) => void): () => void;
  /** Stops this window's Export All between documents. */
  cancelExport?(): void;
  /** Shows the finished export's folder in the file manager. */
  showExport?(): void;
  /** Windows: pops the application menu at a point in the window. */
  popupMenu(x: number, y: number): void;
}

/** The shell's own part of an intent: the library and the sidebar. */
export interface ShellIntents {
  newDocument(): void;
  quickOpen(): void;
  /** File › Import… (P2.8b's picker, into the folder on screen). */
  importFiles(): void;
  /** File › Open Link… (P4.5): join a shared document from a pasted link. */
  openLink(): void;
  /** File › Import Folder… (IM2), into the folder on screen. */
  importFolder?(): void;
  toggleSidebar(): void;
  /** File › Version History… for the document on screen (P4.8). */
  versionHistory?(): void;
  /** File › Send a Copy ▸ for the document on screen (P2.8+). */
  sendCopy?(kind: SendCopyKind): void;
  /** File › Print… (E6): the document, once its images have loaded. */
  print?(): void;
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

// The text size steps and their pill live with the page write path, shared
// with the palette (`lib/prefs/page-choices.ts`).
export {
  currentTextSize,
  resetTextSizeWithPill as resetTextSize,
  stepTextSizeWithPill as stepTextSize,
} from "@/lib/prefs/page-choices";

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
    case "importFolder":
      shell.importFolder?.();
      break;
    case "doc.versions":
      shell.versionHistory?.();
      break;
    case "openLink":
      shell.openLink();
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
      // This document's width (preferences §4.5 "Desktop View menu").
      choosePageWidth(intent.slice("page.width.".length) as MenuPageWidth);
      break;
    case "page.font.default":
    case "page.font.sans":
    case "page.font.serif":
    case "page.font.mono":
    case "page.font.legible":
      choosePageKnob("font", intent.slice("page.font.".length) as MenuPageFont);
      break;
    case "text.larger":
      stepTextSizeWithPill(1);
      break;
    case "text.smaller":
      stepTextSizeWithPill(-1);
      break;
    case "text.reset":
      resetTextSizeWithPill();
      break;
    case "reading.toggle":
      setReadingMode(!isReadingMode());
      break;
    case "doc.print":
      shell.print?.();
      break;
    case "sendCopy.md":
    case "sendCopy.html":
    case "sendCopy.tinydoc":
    case "sendCopy.copyMarkdown":
    case "sendCopy.share":
      shell.sendCopy?.(intent.slice("sendCopy.".length) as SendCopyKind);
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
  /** File › Send a Copy ▸ works in this window. */
  canExport?: boolean;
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
    canExport: shell.canExport === true,
    playground: shell.playground === true,
    canSaveTemplate: shell.canSaveTemplate === true,
    outline: readChoice(OUTLINE_OPEN_CHOICE).last,
    simpleToolbar: readChoice(TOOLBAR_DENSITY_CHOICE).last === "simple",
    readingMode: isReadingMode(),
    spellcheck: prefs.spellcheck,
    ...(page
      ? { pageWidth: shownPageWidth() ?? page.width, pageFont: page.font }
      : {}),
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
    stepTextSizeWithPill(event.deltaY < 0 ? 1 : -1);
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
