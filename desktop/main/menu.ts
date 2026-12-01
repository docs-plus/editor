/**
 * The production menu (UX design §2.3, §2.4; P2.9a). The template is data
 * (`menu-template.ts`); this module installs it and keeps it in step with
 * the focused window:
 * - each window reports what its menu shows (`app.menuState`): check marks,
 *   radio items, enablement. Main rebuilds the menu when the focused
 *   window's state changes and when focus moves to another window;
 * - an item that acts on the document sends `app.menuIntent` to the
 *   focused app window, which runs it (`components/desktop/menu-intents.ts`);
 * - on Windows the hidden title bar has no menu bar, so the ≡ button, Alt
 *   and F10 pop the same menu (`app.popupMenu`).
 *
 * There is still no Reload, Force Reload, Toggle DevTools or zoom item, so
 * their accelerators don't exist.
 */
import {
  app,
  type BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from "electron";

import { HELP_URL } from "../shared/app-identity";
import type { MenuIntent, MenuState } from "../shared/menu-intents";
import { diagnostics } from "./diagnostics";
import { buildMenuTemplate } from "./menu-template";
import {
  FEEDBACK_EMAIL,
  reportChoice,
  reportDialog,
  reportTarget,
} from "./report-problem";
import { testHooks } from "./test-hooks";
import { chromePlatform } from "./window-chrome";

export type AppMenuDeps = {
  /** The app window menus act on: the focused one, else the newest. */
  focusedWindow: () => BrowserWindow | null;
  /** Opens a window on Recent (File › New Window). */
  newWindow: () => void;
  /** Opens Settings, or brings it forward (⌘,). */
  openSettings: () => void;
  /** The update feed's items (P3.3). */
  checkForUpdates: () => void;
  restartToUpdate: () => void;
  updateReady: () => boolean;
  /** Help › What's New: the bundled release notes. */
  openWhatsNew: () => void;
  /** Live sharing is on (P4.5): File › Open Link… shows. */
  sharing?: boolean;
  /** File › Export All…, over the window the menu acts on. */
  exportAll?: (window: BrowserWindow | null) => void;
};

/** At most one menu rebuild per this many ms from `app.menuState`. */
export const REBUILD_MS = 16;

export class AppMenu {
  private readonly states = new Map<number, string>();
  private shownFor: number | null = null;
  private shownState = "";
  private shownReady = false;
  private menu: Menu | null = null;

  constructor(private readonly deps: AppMenuDeps) {}

  install(): void {
    this.rebuild();
    app.on("browser-window-focus", () => this.rebuild());
  }

  /** A window's state; the menu follows it if that window is focused. */
  setState(windowId: number, state: MenuState): void {
    const json = JSON.stringify(state);
    if (this.states.get(windowId) === json) return;
    this.states.set(windowId, json);
    if (this.deps.focusedWindow()?.id === windowId) this.scheduleRebuild();
  }

  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * A page reports on every change, and a hostile one could report in a
   * loop: rebuilds coalesce to one per {@link REBUILD_MS}.
   */
  private scheduleRebuild(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.rebuild();
    }, REBUILD_MS);
  }

  forget(windowId: number): void {
    this.states.delete(windowId);
  }

  /** Something the menu shows outside a window changed (an update is ready). */
  refresh(): void {
    this.rebuild();
  }

  /** The Windows ≡ button (and Alt, F10): the whole menu, under the button. */
  popup(window: BrowserWindow, x: number, y: number): void {
    this.rebuild();
    this.menu?.popup({ window, x, y });
  }

  /** What the focused window's state says, as the menu reads it (tests). */
  stateOf(windowId: number): MenuState {
    const json = this.states.get(windowId);
    return json ? (JSON.parse(json) as MenuState) : {};
  }

  private send(intent: MenuIntent): void {
    const window = this.deps.focusedWindow();
    if (!window || window.isDestroyed()) return;
    diagnostics.log("menu_intent", { window: window.id });
    window.webContents.send("app.menuIntent", { intent });
  }

  /**
   * Help › Report a Problem… (P3.4): the native dialog, then the mail app
   * or the issue form. Only versions go out, never document content.
   */
  private reporting = false;

  private async reportProblem(): Promise<void> {
    // One dialog at a time: a second click (or a stuck key) while it shows
    // does nothing (#239 review).
    if (this.reporting) {
      diagnostics.log("report_already_open");
      return;
    }
    this.reporting = true;
    const options = reportDialog(FEEDBACK_EMAIL !== null);
    const parent = this.deps.focusedWindow();
    const box = {
      type: "none" as const,
      title: "Report a Problem",
      message: options.message,
      detail: options.detail,
      buttons: options.buttons,
      defaultId: options.defaultId,
      cancelId: options.cancelId,
      noLink: true,
    };
    try {
      const { response } =
        parent && !parent.isDestroyed()
          ? await dialog.showMessageBox(parent, box)
          : await dialog.showMessageBox(box);
      const choice = reportChoice(options, response);
      diagnostics.log("report_choice", { choice });
      const url = reportTarget(choice, FEEDBACK_EMAIL, {
        version: app.getVersion(),
        platform: process.platform,
        osVersion: process.getSystemVersion(),
        arch: process.arch,
      });
      if (url) openFromMain(url);
    } catch {
      diagnostics.log("report_failed");
    } finally {
      this.reporting = false;
    }
  }

  private rebuild(): void {
    const focused = this.deps.focusedWindow();
    const id = focused?.id ?? null;
    const json = id === null ? "" : (this.states.get(id) ?? "");
    const ready = this.deps.updateReady();
    if (
      this.menu &&
      id === this.shownFor &&
      json === this.shownState &&
      ready === this.shownReady
    )
      return;
    this.shownFor = id;
    this.shownState = json;
    this.shownReady = ready;
    const template: MenuItemConstructorOptions[] = buildMenuTemplate({
      platform: chromePlatform,
      state: json ? (JSON.parse(json) as MenuState) : {},
      send: (intent) => this.send(intent),
      newWindow: () => this.deps.newWindow(),
      openSettings: () => this.deps.openSettings(),
      sharing: this.deps.sharing,
      ...(this.deps.exportAll
        ? { exportAll: () => this.deps.exportAll?.(this.deps.focusedWindow()) }
        : {}),
      openHelp: () => {
        diagnostics.log("help_opened");
        openFromMain(HELP_URL);
      },
      openWhatsNew: () => this.deps.openWhatsNew(),
      reportProblem: () => void this.reportProblem(),
      showAbout: () => app.showAboutPanel(),
      checkForUpdates: () => this.deps.checkForUpdates(),
      restartToUpdate: () => this.deps.restartToUpdate(),
      updateReady: ready,
    });
    this.menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(this.menu);
  }
}

/**
 * A fixed URL main itself chose (Help, the issue form, the feedback
 * `mailto:`): no page asked, so the renderer's link gate doesn't apply.
 * Test builds may log instead of opening (`TINYDOCY_EXTERNAL_OPEN=log`).
 */
function openFromMain(url: string): void {
  if (testHooks?.externalOpenLogOnly) return;
  void shell
    .openExternal(url)
    .catch(() => diagnostics.log("external_open_failed"));
}
