/**
 * The consent window (P4.4a; details spec §8.2 "Consent"): a small modal
 * window owned by main, over the document's window, never a message box
 * (it holds a name field, the terms link and inline errors). The document
 * window can't publish anything without it: `share.start` waits here.
 *
 * It loads `app://tinydocy/consent` with the same sandboxed preload as
 * every window. Its sender kind is `consent` (`ipc.ts`): it may call only
 * `consent.info`, `consent.answer`, `app.hello` and `shell.openLink`, and
 * only while its request is open (`ConsentBroker`). Closing it, or Esc, is
 * Cancel.
 */
import { join } from "node:path";

import { BrowserWindow, nativeTheme } from "electron";

import { APP_ORIGIN } from "../shared/app-identity";
import { fail, type IpcResult, ok } from "../shared/errors";
import type { ConsentDetails } from "../shared/ipc-contract";
import { installContextMenu } from "./context-menu";
import { diagnostics } from "./diagnostics";
import type {
  AskConsent,
  ConsentAnswer,
  ConsentBroker,
} from "./share-handlers";
import { testHooks } from "./test-hooks";

export const CONSENT_SIZE = { width: 460, height: 520 } as const;

export function createAskConsent(options: {
  appPath: string;
  broker: ConsentBroker;
  /** The document window (`null` once it closed). */
  parentOf: (windowId: number) => BrowserWindow | null;
  /** The consent window loaded a new page or closed: it says hello again. */
  forget: (windowId: number) => void;
}): AskConsent {
  return (windowId, details, answer) =>
    new Promise<void>((resolve) => {
      const parent = options.parentOf(windowId);
      if (!parent) {
        resolve();
        return;
      }
      const window = new BrowserWindow({
        parent,
        modal: true,
        width: CONSENT_SIZE.width,
        height: CONSENT_SIZE.height,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        title: "Share",
        backgroundColor: nativeTheme.shouldUseDarkColors
          ? "#0a0a0a"
          : "#ffffff",
        webPreferences: {
          preload: join(options.appPath, "preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          nodeIntegrationInWorker: false,
          webviewTag: false,
          safeDialogs: true,
          navigateOnDragDrop: false,
          spellcheck: true,
          devTools: !testHooks?.hidden,
        },
      });
      const id = window.id;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        options.broker.forget(id);
        options.forget(id);
        resolve();
      };
      options.broker.register(
        id,
        details,
        async (value: ConsentAnswer): Promise<IpcResult<null>> => {
          if (done) return fail("forbidden");
          const result = await answer(value);
          // Share went through (or Cancel): close. A refused name stays open.
          if (result.ok) {
            finish();
            if (!window.isDestroyed()) window.close();
          }
          return result.ok ? ok(null) : result;
        },
      );
      diagnostics.log("consent_opened");
      installContextMenu(window);
      window.webContents.on("did-navigate", () => options.forget(id));
      window.once("ready-to-show", () => {
        if (testHooks?.hidden !== true) window.show();
      });
      window.on("closed", finish);
      parent.once("closed", () => {
        if (!window.isDestroyed()) window.close();
      });
      void window.loadURL(`${APP_ORIGIN}/consent`).catch(() => {
        diagnostics.log("consent_load_failed");
        if (!window.isDestroyed()) window.close();
      });
    });
}

export type { ConsentDetails };
