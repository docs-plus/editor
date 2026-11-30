/**
 * The IPC adapter (desktop architecture §7 "Sender checks"): every call
 * must come from the top frame of a window main created, whose URL is on
 * the app origin, on a channel the contract declares. Then the
 * Electron-free `doc-handlers` take over. A YouTube iframe has no preload,
 * and a frame that reaches `ipcRenderer` anyway is refused here.
 */
import { BrowserWindow, type IpcMainInvokeEvent, ipcMain } from "electron";

import { fail } from "../shared/errors";
import {
  CALL_CHANNELS,
  type CallChannel,
  type SenderKind,
  senderMayCall,
} from "../shared/ipc-contract";
import {
  CSP_REPORT_WINDOW_MS,
  CSP_REPORTS_PER_WINDOW,
  reportToken,
} from "./csp-reports";
import { diagnostics } from "./diagnostics";
import type { DocHandlers } from "./doc-handlers";
import { FixedWindowLimiter } from "./rate-limit";
import { isAppUrl } from "./session-hardening";
import { SettingsLimits } from "./settings-limits";
import type { WindowManager } from "./windows";

/** The windows main created: document windows and the Settings window. */
export type AppWindows = {
  windows: WindowManager;
  isSettings: (windowId: number) => boolean;
  /** The consent window while its request is open (P4.4a). */
  isConsent?: (windowId: number) => boolean;
};

// The Settings window holds no document, so it gets the Settings channels
// only (P2.9b, `channelAllowed`).

/** CSP violations the preload reports, for diagnostics (directive only). */
export const CSP_REPORT_CHANNEL = "diag.csp";

function trustedSender(
  event: {
    sender: Electron.WebContents;
    senderFrame: Electron.WebFrameMain | null;
  },
  app: AppWindows,
): { windowId: number; kind: SenderKind } | null {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return null;
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return null;
  const kind: SenderKind | null = app.windows.isOurs(window.id)
    ? "document"
    : app.isSettings(window.id)
      ? "settings"
      : app.isConsent?.(window.id)
        ? "consent"
        : null;
  if (!kind || !isAppUrl(frame.url)) return null;
  return { windowId: window.id, kind };
}

export function installIpc(handlers: DocHandlers, app: AppWindows): void {
  const limits = new SettingsLimits();
  for (const channel of CALL_CHANNELS) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, raw: unknown) => {
      const sender = trustedSender(event, app);
      if (sender === null || !senderMayCall(sender.kind, channel, raw)) {
        diagnostics.log("sender_refused", { channel });
        return fail("forbidden");
      }
      if (!limits.allow(sender.windowId, channel)) {
        diagnostics.log("settings_rate_limited", { channel });
        return fail("rate_limited");
      }
      return handlers.dispatch(channel as CallChannel, sender.windowId, raw);
    });
  }
  // SEC-010: a page can't flush the diagnostics ring with reports.
  const cspReports = new FixedWindowLimiter(
    CSP_REPORTS_PER_WINDOW,
    CSP_REPORT_WINDOW_MS,
  );
  ipcMain.on(
    CSP_REPORT_CHANNEL,
    (event, directive: unknown, scheme: unknown) => {
      const windowId = trustedSender(event, app)?.windowId ?? null;
      if (windowId === null) return;
      const verdict = cspReports.take(windowId);
      if (verdict === "first_drop")
        diagnostics.log("csp_reports_dropped", { window: windowId });
      if (verdict !== "ok") return;
      diagnostics.log("csp_violation", {
        directive: reportToken(directive),
        scheme: reportToken(scheme),
      });
    },
  );
}
