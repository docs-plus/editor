/**
 * The Settings window (P2.9b; UX §7, preferences design §4.1): one
 * instance, 680 × 520, resizable in height only, its own page
 * (`app://tinydocy/settings`) that never loads the editor chunk.
 *
 * - Opening it again brings it forward; an opener that names a pane
 *   ("Page settings…") switches to it (`settings.pane`).
 * - It runs with the same sandbox and preload as a document window, but
 *   main lets it call only the Settings channels (`ipc.ts`,
 *   `SETTINGS_WINDOW_CHANNELS`): it holds no document.
 * - It is not a document window: quitting doesn't wait on it, and closing
 *   it flushes nothing.
 */
import { join } from "node:path";

import { app, BrowserWindow, nativeTheme, screen } from "electron";

import { APP_ORIGIN } from "../shared/app-identity";
import type { SettingsPane } from "../shared/prefs-contract";
import { installContextMenu } from "./context-menu";
import { diagnostics } from "./diagnostics";
import { testHooks } from "./test-hooks";
import { fitToWorkArea } from "./window-chrome";

export const SETTINGS_SIZE = { width: 680, height: 520 } as const;
const MIN_HEIGHT = 360;
/** No real height limit: the window is resizable in height only. */
const MAX_HEIGHT = 100_000;

/** The window's width at an interface zoom: 680 CSS px of panes. */
export function settingsWidth(zoom: number): number {
  return Math.round(SETTINGS_SIZE.width * zoom);
}

const BACKGROUND = { light: "#ffffff", dark: "#0a0a0a" } as const;

export class SettingsWindow {
  private window: BrowserWindow | null = null;

  constructor(
    private readonly appPath: string,
    private readonly options: {
      /** The interface zoom factor every app window uses. */
      zoomFactor: () => number;
      /** It loaded a new page: it must say hello again. */
      onNewDocument: (windowId: number) => void;
      onClosed: (windowId: number) => void;
    },
  ) {}

  isOurs(windowId: number): boolean {
    return this.window !== null && this.window.id === windowId;
  }

  get(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  open(pane?: SettingsPane): BrowserWindow {
    const existing = this.get();
    if (existing) {
      diagnostics.log("settings_focused");
      if (pane) existing.webContents.send("settings.pane", { pane });
      if (testHooks?.hidden !== true) {
        if (existing.isMinimized()) existing.restore();
        existing.show();
        existing.focus();
      }
      return existing;
    }
    const zoom = this.options.zoomFactor();
    const size = fitToWorkArea(
      settingsWidth(zoom),
      SETTINGS_SIZE.height,
      screen.getPrimaryDisplay().workArea,
    );
    const window = new BrowserWindow({
      width: size.width,
      height: size.height,
      minWidth: size.width,
      maxWidth: size.width,
      minHeight: Math.min(MIN_HEIGHT, size.height),
      maximizable: false,
      fullscreenable: false,
      minimizable: true,
      show: false,
      title: "Settings",
      backgroundColor: nativeTheme.shouldUseDarkColors
        ? BACKGROUND.dark
        : BACKGROUND.light,
      webPreferences: {
        preload: join(this.appPath, "preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webviewTag: false,
        safeDialogs: true,
        navigateOnDragDrop: false,
        // Linux: bundled dictionaries only (spellcheck.ts, #100).
        spellcheck: true,
        devTools: !app.isPackaged,
      },
    });
    this.window = window;
    const id = window.id;
    diagnostics.log("settings_opened");
    const contents = window.webContents;
    contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
    const applyZoom = () => {
      if (!contents.isDestroyed())
        contents.setZoomFactor(this.options.zoomFactor());
    };
    contents.on("zoom-changed", applyZoom);
    contents.on("did-finish-load", applyZoom);
    contents.on("did-navigate", () => this.options.onNewDocument(id));
    installContextMenu(window);
    window.once("ready-to-show", () => {
      if (testHooks?.hidden !== true) window.show();
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
      this.options.onClosed(id);
    });
    const query = pane ? `?pane=${pane}` : "";
    void window.loadURL(`${APP_ORIGIN}/settings${query}`).catch(() => {
      diagnostics.log("settings_load_failed");
    });
    return window;
  }

  /**
   * Applies the interface zoom (Settings › General) to this window, which
   * grows with it so the panes keep their 680 px layout (#216 review).
   */
  setZoomFactor(factor: number): void {
    const window = this.get();
    if (!window) return;
    window.webContents.setZoomFactor(factor);
    // Never wider or taller than the display it is on (a 200 % zoom on a
    // small screen).
    const area = screen.getDisplayMatching(window.getBounds()).workArea;
    const [, current] = window.getSize();
    const { width, height } = fitToWorkArea(
      settingsWidth(factor),
      Math.max(current, MIN_HEIGHT),
      area,
    );
    window.setMinimumSize(width, Math.min(MIN_HEIGHT, height));
    window.setMaximumSize(width, MAX_HEIGHT);
    window.setSize(width, height);
  }

  /** Follows the theme: the background shown while it paints. */
  setBackground(dark: boolean): void {
    this.get()?.setBackgroundColor(dark ? BACKGROUND.dark : BACKGROUND.light);
  }
}
