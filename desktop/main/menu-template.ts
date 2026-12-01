/**
 * The application menu as data (UX design §2.4, §4.6; preferences design
 * §4.5 "Desktop View menu"). Electron-free apart from types, so a unit test
 * checks every platform's menu: order, accelerators, roles and that no
 * Reload, DevTools or zoom item exists (§2.3).
 *
 * Rules it follows:
 * - Undo and Redo are intents, never the `undo` role, which would run
 *   contenteditable's own undo and bypass ProseMirror and Yjs (§2.4). Keys
 *   the page already binds (Undo, Redo, New Document, Quick Open) are shown
 *   but not registered (`registerAccelerator: false`), so a key press never
 *   runs twice; a click sends the intent.
 * - Cut, Copy, Paste and Select All keep their roles: Chromium routes them
 *   through the clipboard pipeline ProseMirror already handles.
 * - ⌘+ / ⌘− / ⌘0 step the document's Text size (preferences C2). Interface
 *   zoom has no key and no menu item.
 * - Keys that are AltGr (Ctrl+Alt) off macOS are menu-only there (§4.6):
 *   New Window, Import and Reading Mode.
 */
import type { MenuItemConstructorOptions } from "electron";

import { type AppKeyId, menuAccelerator } from "@/lib/app-keymap";

import {
  MENU_PAGE_FONTS,
  MENU_PAGE_WIDTHS,
  type MenuIntent,
  type MenuPageFont,
  type MenuPageWidth,
  type MenuState,
} from "../shared/menu-intents";

export type MenuPlatform = "darwin" | "win32" | "linux";

export type MenuDeps = {
  platform: MenuPlatform;
  /** The focused window's state (an empty object when none said). */
  state: MenuState;
  /** Sends an intent to the focused app window. */
  send: (intent: MenuIntent) => void;
  /** Opens a window on Recent (UX §2.6: never an "Untitled" document). */
  newWindow: () => void;
  /** Opens TinyDocy's help page in the system browser. */
  openHelp: () => void;
  /** Help › What's New: the bundled release notes (P3.4). */
  openWhatsNew: () => void;
  /** Help › Report a Problem…: the email-or-GitHub dialog (P3.4). */
  reportProblem: () => void;
  /** Windows and Linux "About TinyDocy" (macOS uses the role). */
  showAbout: () => void;
  /** Opens Settings (P2.9b), or brings it forward. */
  openSettings: () => void;
  /** Check for Updates… (P3.3): Settings › Updates, and a check. */
  checkForUpdates: () => void;
  /** Restart to Update… (P3.3, UX §5.7), shown once an update is ready. */
  restartToUpdate: () => void;
  updateReady: boolean;
  /** Live sharing is on in this build (P4.5): File › Open Link… shows. */
  sharing?: boolean;
  /** File › Export All… (UX §5.4): main's picker over the focused window. */
  exportAll?: () => void;
};

const WIDTH_LABELS: Record<MenuPageWidth, string> = {
  narrow: "Narrow",
  standard: "Standard",
  wide: "Wide",
  full: "Full",
};

const FONT_LABELS: Record<MenuPageFont, string> = {
  default: "Default",
  sans: "Sans",
  serif: "Serif",
  mono: "Mono",
  legible: "Legible",
};

const separator: MenuItemConstructorOptions = { type: "separator" };

export function buildMenuTemplate(
  deps: MenuDeps,
): MenuItemConstructorOptions[] {
  const { platform, state, send } = deps;
  const mac = platform === "darwin";
  const item = (
    label: string,
    intent: MenuIntent,
    extra: Partial<MenuItemConstructorOptions> = {},
  ): MenuItemConstructorOptions => ({
    label,
    id: intent,
    click: () => send(intent),
    ...extra,
  });
  /** The key from the app keymap (`lib/app-keymap.ts`), if this OS has one. */
  const key = (id: AppKeyId) => menuAccelerator(id, mac);
  const hasDoc = state.hasDoc === true;
  const sendable = hasDoc && state.canExport === true;
  const size = state.textSize;
  const atMax =
    size !== undefined &&
    state.maxTextSize !== undefined &&
    size >= state.maxTextSize;
  const atMin =
    size !== undefined &&
    state.minTextSize !== undefined &&
    size <= state.minTextSize;

  // ⌘, (UX Q2). The desktop page takes the key before the editor's
  // Subscript does (`desktop-shell.tsx`), so it opens Settings everywhere.
  const settings: MenuItemConstructorOptions = {
    label: "Settings…",
    id: "settings.open",
    ...key("settings.open"),
    click: () => deps.openSettings(),
  };

  // P3.3 (UX §2.4, §5.7): the app menu on macOS, Help elsewhere.
  const updateItems: MenuItemConstructorOptions[] = [
    {
      label: mac ? "Check for Updates…" : "Check for updates…",
      id: "update.check",
      click: () => deps.checkForUpdates(),
    },
    ...(deps.updateReady
      ? [
          {
            label: mac ? "Restart to Update…" : "Restart to update…",
            id: "update.restart",
            click: () => deps.restartToUpdate(),
          },
        ]
      : []),
  ];

  const appMenu: MenuItemConstructorOptions = {
    role: "appMenu",
    submenu: [
      { role: "about" },
      ...updateItems,
      separator,
      settings,
      separator,
      { role: "services" },
      separator,
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      separator,
      { role: "quit" },
    ],
  };

  const fileMenu: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      // The page binds ⌘N and ⌘O (`desktop-shell.tsx`), so the menu only
      // shows them: one key press never runs twice.
      item("New Document", "doc.new", {
        ...key("doc.new"),
        registerAccelerator: false,
      }),
      {
        label: "New Window",
        id: "window.new",
        click: () => deps.newWindow(),
        ...key("window.new"),
      },
      separator,
      item("Quick Open…", "quickOpen", {
        ...key("quickOpen"),
        registerAccelerator: false,
      }),
      // Templates (TM1; onboarding design §3.4): no shortcut (⌘⇧N is New
      // Folder). The picker lists the starters and recent ones.
      item(mac ? "New from Template…" : "New from template…", "template.new"),
      item(mac ? "Manage Templates…" : "Manage templates…", "template.manage"),
      separator,
      item("Import…", "import", {
        ...key("import"),
        enabled: state.canImport === true,
      }),
      // macOS's Import… dialog takes folders too; the others can't mix
      // files and folders in one dialog (onboarding §5.1).
      ...(mac
        ? []
        : [
            item("Import folder…", "importFolder", {
              enabled: state.canImport === true,
            }),
          ]),
      ...(deps.sharing ? [item("Open Link…", "openLink")] : []),
      ...(deps.exportAll
        ? [
            {
              label: mac ? "Export All…" : "Export all…",
              id: "export.all",
              click: () => deps.exportAll?.(),
            },
          ]
        : []),
      separator,
      // P2.8+ (details spec §8.1): the ⋯ menu's Send a Copy ▸ for the
      // document on screen, and Print… on ⌘P, the HIG's key (UX §4.6
      // keeps it free for Print; the page binds it only on the web).
      {
        label: mac ? "Send a Copy" : "Send a copy",
        id: "sendCopy",
        enabled: sendable,
        submenu: [
          item("Markdown…", "sendCopy.md", { enabled: sendable }),
          item(mac ? "Web Page…" : "Web page…", "sendCopy.html", {
            enabled: sendable,
          }),
          item(
            mac ? "TinyDocy Document…" : "TinyDocy document…",
            "sendCopy.tinydoc",
            { enabled: sendable },
          ),
          separator,
          item("Copy as Markdown", "sendCopy.copyMarkdown", {
            enabled: sendable,
          }),
          // The macOS Share menu; Windows Share needs a native add-on.
          ...(mac
            ? [item("Share…", "sendCopy.share", { enabled: sendable })]
            : []),
        ],
      },
      item("Print…", "doc.print", {
        accelerator: "CmdOrCtrl+P",
        enabled: hasDoc,
      }),
      separator,
      // P4.8: the document on screen's versions.
      item(mac ? "Version History…" : "Version history…", "doc.versions", {
        enabled: hasDoc,
      }),
      separator,
      // One document per window until tabs arrive, so ⌘W closes the
      // window (UX §2.6: ⌘W on the last tab closes the window).
      {
        label: mac ? "Close Window" : "Close window",
        role: "close",
        ...key("window.close"),
      },
      ...(mac
        ? []
        : [separator, settings, separator, { role: "quit" as const }]),
    ],
  };

  const spelling: MenuItemConstructorOptions = {
    label: "Spelling",
    submenu: [
      item(
        mac ? "Check Spelling While Typing" : "Check spelling while typing",
        "spellcheck.toggle",
        { type: "checkbox", checked: state.spellcheck !== false },
      ),
    ],
  };

  const editMenu: MenuItemConstructorOptions = {
    label: "Edit",
    submenu: [
      item("Undo", "edit.undo", {
        accelerator: "CmdOrCtrl+Z",
        registerAccelerator: false,
        enabled: hasDoc,
      }),
      item("Redo", "edit.redo", {
        accelerator: mac ? "Shift+Cmd+Z" : "Ctrl+Y",
        registerAccelerator: false,
        enabled: hasDoc,
      }),
      separator,
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "pasteAndMatchStyle" },
      { role: "delete" },
      separator,
      { role: "selectAll" },
      separator,
      spelling,
    ],
  };

  const pageWidth: MenuItemConstructorOptions = {
    label: mac ? "Page Width" : "Page width",
    enabled: hasDoc,
    submenu: MENU_PAGE_WIDTHS.map((width) =>
      item(WIDTH_LABELS[width], `page.width.${width}`, {
        type: "radio",
        checked: state.pageWidth === width,
      }),
    ),
  };

  const textSize: MenuItemConstructorOptions = {
    label: mac ? "Text Size" : "Text size",
    submenu: [
      item(mac ? "Larger Text" : "Larger text", "text.larger", {
        ...key("text.larger"),
        enabled: !atMax,
      }),
      // ⌘+ (Shift+= on US layouts, the numpad +) as a hidden twin, so
      // both keys work while the menu shows one.
      item("Larger Text (+)", "text.larger", {
        id: "text.larger.plus",
        accelerator: "CmdOrCtrl+Plus",
        visible: false,
        acceleratorWorksWhenHidden: true,
        enabled: !atMax,
      }),
      item(mac ? "Smaller Text" : "Smaller text", "text.smaller", {
        ...key("text.smaller"),
        enabled: !atMin,
      }),
      item(mac ? "Actual Size" : "Actual size", "text.reset", {
        ...key("text.reset"),
      }),
    ],
  };

  const font: MenuItemConstructorOptions = {
    label: "Font",
    submenu: MENU_PAGE_FONTS.map((id) =>
      item(FONT_LABELS[id], `page.font.${id}`, {
        type: "radio",
        checked: state.pageFont === id,
      }),
    ),
  };

  const viewMenu: MenuItemConstructorOptions = {
    label: "View",
    submenu: [
      item(
        state.sidebar === false
          ? mac
            ? "Show Sidebar"
            : "Show sidebar"
          : mac
            ? "Hide Sidebar"
            : "Hide sidebar",
        "sidebar.toggle",
        {
          ...key("sidebar.toggle"),
          enabled: state.hasSidebar === true,
        },
      ),
      item(
        state.outline === false
          ? mac
            ? "Show Outline"
            : "Show outline"
          : mac
            ? "Hide Outline"
            : "Hide outline",
        "outline.toggle",
        { enabled: hasDoc },
      ),
      item(
        mac ? "Simplified Toolbar" : "Simplified toolbar",
        "toolbar.simple.toggle",
        { type: "checkbox", checked: state.simpleToolbar === true },
      ),
      separator,
      pageWidth,
      textSize,
      font,
      item(mac ? "Reading Mode" : "Reading mode", "reading.toggle", {
        type: "checkbox",
        checked: state.readingMode === true,
        enabled: hasDoc,
        ...key("reading.toggle"),
      }),
      separator,
      {
        role: "togglefullscreen",
        ...key("fullscreen.toggle"),
      },
    ],
  };

  // Document (OB1; UX §2.4): Reset Playground… while it is shown. Later
  // PRs add Save as Template… here.
  const documentMenu: MenuItemConstructorOptions = {
    label: "Document",
    submenu: [
      item(mac ? "Save as Template…" : "Save as template…", "template.save", {
        enabled: state.canSaveTemplate === true,
      }),
      separator,
      item("Reset Playground…", "playground.reset", {
        enabled: state.playground === true,
      }),
    ],
  };

  const windowMenu: MenuItemConstructorOptions = mac
    ? {
        role: "windowMenu",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          separator,
          { role: "front" },
        ],
      }
    : {
        label: "Window",
        submenu: [{ role: "minimize" }],
      };

  const helpMenu: MenuItemConstructorOptions = {
    role: "help",
    submenu: [
      {
        label: mac ? "TinyDocy Help" : "TinyDocy help",
        id: "help.open",
        click: () => deps.openHelp(),
        ...(mac ? {} : { accelerator: "F1" }),
      },
      {
        label: mac ? "What's New" : "What's new",
        id: "help.whatsNew",
        click: () => deps.openWhatsNew(),
      },
      // ⌘/ (OB2): the page binds it by the physical key, so the menu only
      // shows it.
      item(
        mac ? "Keyboard Shortcuts" : "Keyboard shortcuts",
        "shortcuts.open",
        {
          ...key("shortcuts.open"),
          registerAccelerator: false,
        },
      ),
      separator,
      {
        label: mac ? "Report a Problem…" : "Report a problem…",
        id: "help.report",
        click: () => deps.reportProblem(),
      },
      ...(mac
        ? []
        : [
            separator,
            ...updateItems,
            separator,
            {
              label: "About TinyDocy",
              id: "help.about",
              click: () => deps.showAbout(),
            },
          ]),
    ],
  };

  return [
    ...(mac ? [appMenu] : []),
    fileMenu,
    editMenu,
    viewMenu,
    documentMenu,
    windowMenu,
    helpMenu,
  ];
}
