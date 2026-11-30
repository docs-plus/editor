/**
 * Document windows (plan P2.5; UX design §2.3, §2.6, §3.1). One window per
 * document (D-A3). Each window:
 * - starts hidden and is shown on `ready-to-show`, over a background that
 *   matches the OS theme, so there is no white flash;
 * - runs sandboxed with context isolation and only the preload's bridge;
 * - can't zoom the page (visual zoom limited to 1; a zoom key or gesture
 *   is reset to the interface zoom, Settings › General, P2.9b);
 * - has no reload or DevTools item in the menu (menu.ts);
 * - knows which document main opened it for (`app.hello` returns it).
 *
 * - has its OS's window chrome (P2.9a, UX §2.1): on macOS a unified 40 px
 *   title bar row (`hiddenInset`) with the traffic lights centred in it; on
 *   Windows a hidden title bar whose caption buttons Windows draws
 *   (`titleBarOverlay`, recoloured with the theme); on Linux the native
 *   frame and menu bar. The renderer draws the row (`desktop-titlebar.tsx`)
 *   and learns full screen through `app.windowState`;
 * - has a native context menu (`context-menu.ts`).
 *
 * `TINYDOCY_HIDDEN=1` (test builds only, `test-hooks.ts`) never shows a
 * window, for local runs on a desktop that must stay undisturbed.
 */
import { join } from "node:path";

import { app, BrowserWindow, nativeTheme } from "electron";

import { APP_ORIGIN } from "../shared/app-identity";
import { installContextMenu } from "./context-menu";
import { diagnostics } from "./diagnostics";
import { testHooks } from "./test-hooks";
import {
  CAPTION_COLORS,
  chromeOptions,
  chromePlatform,
  titlebarHeight,
  trafficLightPosition,
} from "./window-chrome";

export const hidden = testHooks?.hidden === true;

const BACKGROUND = { light: "#ffffff", dark: "#0a0a0a" } as const;

export type WindowEvents = {
  /** The window is gone: release its claims and its storage owner. */
  onClosed: (windowId: number) => void;
  /** The user closed it: flush through the bridge first, then `destroy()`. */
  onCloseRequested: (window: BrowserWindow) => void;
  /** It committed a new document (a reload): it must say hello again. */
  onNewDocument: (windowId: number) => void;
  /** Its renderer died: release its claims, then reload or close it. */
  onRendererGone: (window: BrowserWindow) => void;
};

export class WindowManager {
  private readonly docs = new Map<number, string | null>();

  constructor(
    private readonly appPath: string,
    private readonly events: WindowEvents,
  ) {
    // The OS theme, or Settings › Appearance (`themeSource`), changed.
    nativeTheme.on("updated", () => this.followTheme());
  }

  /** The interface zoom factor (Settings › General), 1 until prefs load. */
  private zoom = 1;

  zoomFactor(): number {
    return this.zoom;
  }

  /**
   * Applies the interface zoom to every document window (P2.9b), and keeps
   * the native chrome in step with the zoomed 40 px row (#216 review): the
   * traffic lights stay centred and Windows' caption area as tall.
   */
  setZoomFactor(factor: number): void {
    this.zoom = factor;
    for (const id of this.ids()) {
      const window = this.get(id);
      if (!window) continue;
      window.webContents.setZoomFactor(factor);
      this.fitChrome(window);
    }
  }

  private fitChrome(window: BrowserWindow): void {
    if (chromePlatform === "darwin")
      window.setWindowButtonPosition(trafficLightPosition(this.zoom));
    else if (chromePlatform === "win32")
      window.setTitleBarOverlay({
        ...CAPTION_COLORS[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
        height: titlebarHeight(this.zoom),
      });
  }

  private followTheme(): void {
    const dark = nativeTheme.shouldUseDarkColors;
    for (const id of this.ids()) {
      const window = this.get(id);
      if (!window) continue;
      window.setBackgroundColor(dark ? BACKGROUND.dark : BACKGROUND.light);
      // Windows draws the caption buttons: recolour them with the theme.
      if (chromePlatform === "win32") this.fitChrome(window);
    }
  }

  isOurs(windowId: number): boolean {
    return this.docs.has(windowId);
  }

  /** The document this window shows: the one main opened it for, until it switched. */
  docOf(windowId: number): string | null {
    return this.docs.get(windowId) ?? null;
  }

  /**
   * The window now shows `docId`, or a list when null (`app.showDocument`): a reload or a
   * renderer crash reopens it, not the one main opened the window for.
   */
  setDoc(windowId: number, docId: string | null): void {
    if (this.docs.has(windowId)) this.docs.set(windowId, docId);
  }

  ids(): number[] {
    return [...this.docs.keys()];
  }

  get(windowId: number): BrowserWindow | null {
    const window = BrowserWindow.fromId(windowId);
    return window && !window.isDestroyed() ? window : null;
  }

  /** The window to bring forward when nothing more specific is asked. */
  latest(): BrowserWindow | null {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && this.isOurs(focused.id)) return focused;
    const ids = this.ids();
    return ids.length > 0 ? this.get(ids[ids.length - 1]) : null;
  }

  focus(windowId: number): void {
    const window = this.get(windowId);
    if (!window) return;
    diagnostics.log("window_focused", { window: windowId });
    if (hidden) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  create(docId: string | null): BrowserWindow {
    const window = new BrowserWindow({
      width: 1200,
      height: 820,
      minWidth: 480,
      minHeight: 400,
      show: false,
      title: "TinyDocy",
      ...chromeOptions(
        chromePlatform,
        nativeTheme.shouldUseDarkColors,
        this.zoom,
      ),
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
    const id = window.id;
    this.docs.set(id, docId);
    diagnostics.log("window_created", { window: id, forDoc: docId !== null });

    const contents = window.webContents;
    contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
    contents.on("zoom-changed", () => {
      contents.setZoomFactor(this.zoom);
      diagnostics.log("zoom_refused");
    });
    contents.on("did-finish-load", () => contents.setZoomFactor(this.zoom));
    // Committed main-frame loads only: a navigation main refuses never
    // commits, and the page's preload (and its hello) survive it.
    contents.on("did-navigate", () => this.events.onNewDocument(id));
    contents.on("render-process-gone", (_event, details) => {
      diagnostics.log("renderer_gone", { reason: details.reason });
      this.events.onRendererGone(window);
    });

    installContextMenu(window);
    const sendWindowState = () => {
      if (!contents.isDestroyed())
        contents.send("app.windowState", {
          fullScreen: window.isFullScreen(),
        });
    };
    window.on("enter-full-screen", sendWindowState);
    window.on("leave-full-screen", sendWindowState);
    // A reload starts with the row's default (not full screen).
    contents.on("did-finish-load", sendWindowState);

    window.once("ready-to-show", () => {
      diagnostics.log("window_ready_to_show", { window: id });
      if (!hidden) window.show();
    });
    window.on("close", (event) => {
      event.preventDefault();
      this.events.onCloseRequested(window);
    });
    window.on("closed", () => {
      this.docs.delete(id);
      this.events.onClosed(id);
    });

    void window.loadURL(`${APP_ORIGIN}/`).catch(() => {
      diagnostics.log("window_load_failed", { window: id });
    });
    return window;
  }
}
