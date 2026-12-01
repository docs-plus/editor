/**
 * Help › What's New (P3.4; test and release strategy §5.4; onboarding
 * design §1.5): one window on the bundled release notes
 * (`app://tinydocy/whats-new`, built from `desktop/whats-new/` at build
 * time). Opening it again brings it forward.
 *
 * It is a page to read, nothing more:
 * - no preload, so no bridge and no IPC at all (main's IPC handlers never
 *   see it, and it holds no document);
 * - it never navigates: a click on a release-note link goes to the system
 *   browser through the session's hardening (`session-hardening.ts`), and
 *   any other `app://` page is refused here;
 * - quitting doesn't wait on it, and closing it flushes nothing.
 */
import { app, BrowserWindow, nativeTheme, screen } from "electron";

import { APP_ORIGIN, APP_SCHEME } from "../shared/app-identity";
import { installContextMenu } from "./context-menu";
import { diagnostics } from "./diagnostics";
import { testHooks } from "./test-hooks";
import { WHATS_NEW_PATH, whatsNewMayLoad } from "./whats-new-route";
import { fitToWorkArea } from "./window-chrome";

export const WHATS_NEW_SIZE = { width: 600, height: 640 } as const;

const BACKGROUND = { light: "#ffffff", dark: "#0a0a0a" } as const;

export class WhatsNewWindow {
  private window: BrowserWindow | null = null;

  constructor(
    private readonly options: {
      /** The interface zoom factor every app window uses. */
      zoomFactor: () => number;
    },
  ) {}

  get(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  open(): BrowserWindow {
    const existing = this.get();
    if (existing) {
      diagnostics.log("whats_new_focused");
      if (testHooks?.hidden !== true) {
        if (existing.isMinimized()) existing.restore();
        existing.show();
        existing.focus();
      }
      return existing;
    }
    const zoom = this.options.zoomFactor();
    const size = fitToWorkArea(
      Math.round(WHATS_NEW_SIZE.width * zoom),
      Math.round(WHATS_NEW_SIZE.height * zoom),
      screen.getPrimaryDisplay().workArea,
    );
    const window = new BrowserWindow({
      width: size.width,
      height: size.height,
      minWidth: Math.min(360, size.width),
      minHeight: Math.min(320, size.height),
      fullscreenable: false,
      show: false,
      title: "What's New",
      backgroundColor: nativeTheme.shouldUseDarkColors
        ? BACKGROUND.dark
        : BACKGROUND.light,
      webPreferences: {
        // No preload: the page needs no bridge.
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webviewTag: false,
        safeDialogs: true,
        navigateOnDragDrop: false,
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    });
    this.window = window;
    diagnostics.log("whats_new_opened");
    const contents = window.webContents;
    contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
    const applyZoom = () => {
      if (!contents.isDestroyed())
        contents.setZoomFactor(this.options.zoomFactor());
    };
    contents.on("zoom-changed", applyZoom);
    contents.on("did-finish-load", applyZoom);
    // The session refuses every non-app navigation (and sends a clicked
    // https link to the browser); this refuses the app's other pages, so
    // the window can never become a document window without a preload.
    contents.on("will-navigate", (event) => {
      if (whatsNewMayLoad(event.url)) return;
      if (event.url.startsWith(`${APP_SCHEME}:`)) {
        event.preventDefault();
        diagnostics.log("whats_new_navigation_refused");
      }
    });
    installContextMenu(window);
    window.once("ready-to-show", () => {
      if (testHooks?.hidden !== true) window.show();
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    void window.loadURL(`${APP_ORIGIN}${WHATS_NEW_PATH}`).catch(() => {
      diagnostics.log("whats_new_load_failed");
    });
    return window;
  }

  /** Follows the interface zoom (Settings › General). */
  setZoomFactor(factor: number): void {
    this.get()?.webContents.setZoomFactor(factor);
  }

  /** Follows the theme: the background shown while it paints. */
  setBackground(dark: boolean): void {
    this.get()?.setBackgroundColor(dark ? BACKGROUND.dark : BACKGROUND.light);
  }
}
