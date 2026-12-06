/**
 * TinyDocy desktop main process (desktop architecture §2, §6.3, §10).
 *
 * Order matters:
 * 1. A crash handler, so an uncaught error never opens a modal dialog
 *    (that is what hung #106's Windows runs).
 * 2. `userData` (test builds take `TINYDOCY_USER_DATA`), then the single-instance
 *    lock, which Electron keys on `userData`. A second instance hands its
 *    `argv` to the first and exits before registering anything. The first
 *    starts the crash reporter (local dumps only, strategy §4.6) at once.
 * 3. The privileged `app://` scheme, and macOS `open-file` / `open-url`
 *    listeners inside `will-finish-launching` (else first-launch opens are
 *    lost).
 * 4. On `ready`: protocol, session hardening, menu, IPC, the storage
 *    worker (in parallel with the first window), then the first window.
 *
 * Bundles find each other through `app.getAppPath()` (the staged app
 * folder), never `__dirname`, which Bun.build bakes in at build time.
 */
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  nativeTheme,
  net,
  safeStorage,
  shell,
} from "electron";

import { MAX_ASSET_BYTES } from "@/lib/assets/limits";

import {
  DEEP_LINK_SCHEME,
  DEFAULT_SHARE_HOST,
  DOWNLOAD_PAGE_URL,
} from "../shared/app-identity";
import { SHARE_CLIENT_SCHEMA } from "../shared/limits";
import { StorageClient } from "../storage/client";
import { ASSETS_DIR } from "../storage/engine/assets";
import { createAppFocus } from "./app-focus";
import { installAppProtocol, registerAppScheme } from "./app-protocol";
import { BackupWorkerClient } from "./backup/backup-worker-client";
import { createBackups } from "./backup/backups";
import { createExportAll } from "./backup/export-all";
import {
  DEFAULT_BACKUP_FOLDER_NAME,
  defaultBackupFolder,
} from "./backup/names";
import { nodeBackupFs } from "./backup/node-backup-fs";
import { offerReinstallRestore } from "./backup/reinstall";
import { restoreFromBackup } from "./backup/restore";
import { createAskConsent } from "./consent-window";
import {
  localCrashDumpsDir,
  pruneCrashDumps,
  setCrashDumpsDir,
  startCrashReporter,
} from "./crash-reports";
import {
  DEEP_LINK_PROBES,
  DEEP_LINK_WINDOW_MS,
  DEEP_LINK_WINDOWS,
  type DocExists,
  openDocFromLink,
} from "./deep-link-open";
import { diagnostics } from "./diagnostics";
import { displayPath } from "./display-path";
import { createDocHandlers, ownerOf } from "./doc-handlers";
import {
  armExitWatcher,
  EXIT_BACKSTOP_MS,
  EXIT_WATCHER_LOG,
  exitWatcherCommand,
  takeForcedExits,
} from "./exit-watcher";
import { createFileOps, shortDate } from "./file-ops";
import { electronFileOpsDeps } from "./file-ops-electron";
import { createIndexFanout } from "./index-fanout";
import { installIpc } from "./ipc";
import { fromDeepLink } from "./join-link";
import { type LaunchIntent, parseLaunchArgs, userArgs } from "./launch-args";
import { AppMenu } from "./menu";
import { menuTarget } from "./menu-target";
import { nodeFileOpsFs } from "./node-file-ops-fs";
import { PopupGuard } from "./popup-guard";
import { PrefsStore } from "./prefs-store";
import { QuitCoordinator } from "./quit-coordinator";
import { FixedWindowLimiter } from "./rate-limit";
import { OpenDocRegistry } from "./registry";
import { fetchImageBytes, REMOTE_IMAGE_TIMEOUT_MS } from "./remote-image-net";
import { limitFetches, RemoteImageGrants } from "./remote-image-route";
import { createSealer } from "./secret-sealer";
import { hardenSession, openExternally } from "./session-hardening";
import { createSettingsServices, startExportAll } from "./settings-services";
import { SettingsWindow } from "./settings-window";
import { createShareAssets } from "./share-assets";
import { resolveShareEndpoint, sharingOn } from "./share-endpoint";
import { ConsentBroker, createShareHandlers } from "./share-handlers";
import { createShareService } from "./share-service";
import { installSpellcheckGuard } from "./spellcheck";
import { StorageSupervisor } from "./storage-supervisor";
import {
  joinSyncHold,
  libraryDown,
  quitTestHooks,
  testHooks,
  testSafeStorage,
} from "./test-hooks";
import type { UpdateController } from "./updater/update-controller";
import { createUpdates } from "./updater/updater-electron";
import { WhatsNewWindow } from "./whats-new-window";
import { resetWindow, type WindowResetDeps } from "./window-reset";
import { hidden, WindowManager } from "./windows";

/**
 * The library folder (P2.6 hand-off §2; plan appendix A): under `userData`,
 * except on Windows, where `userData` is the roaming profile and a SQLite
 * library must stay local: `%LOCALAPPDATA%\TinyDocy\library`. A test
 * userData keeps everything in one folder.
 */
function libraryDir(): string {
  if (
    process.platform === "win32" &&
    !testHooks?.userData &&
    process.env.LOCALAPPDATA
  )
    return join(process.env.LOCALAPPDATA, "TinyDocy", "library");
  return join(app.getPath("userData"), "library");
}

/**
 * The readable backups' default folder: `~/TinyDocy Backups` (plan §3.2).
 * A test userData keeps it inside, so a spec never writes to the home
 * folder.
 */
function defaultBackupDir(): string {
  return testHooks?.userData
    ? join(testHooks.userData, DEFAULT_BACKUP_FOLDER_NAME)
    : defaultBackupFolder(app.getPath("home"));
}

/** A local day as `YYYY-MM-DD` (the pill's once-a-day key). */
function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Set by the build (`desktop/build/build.ts`) from the renderer's build env. */
const SYNC_URL = process.env.TINYDOCY_SYNC_URL ?? "ws://127.0.0.1:1234";
/**
 * Live sharing (P4.4): on by default in release builds, which pair only
 * with production (`wss://ws.tiny.docs.plus`, `tiny.docs.plus` links);
 * `TINYDOCY_SHARING=0` turns it off. Test and dev builds: only with
 * `TINYDOCY_SHARING=1` (`sharingOn`).
 */
const SHARING_FLAG = sharingOn(process.env.TINYDOCY_SHARING, {
  testBuild: testHooks !== null,
});
/**
 * The server and link host sharing uses, as one pair (#333 review): with
 * none, Share and Join stay off even with the flag on.
 */
const SHARE_ENDPOINT = resolveShareEndpoint(SYNC_URL, {
  testBuild: testHooks !== null,
  testLinkHost: testHooks?.shareLinkHost,
});
const SHARING = SHARING_FLAG && SHARE_ENDPOINT !== null;
const RUNTIME_STYLE_HASHES: string[] = JSON.parse(
  process.env.TINYDOCY_RUNTIME_STYLE_HASHES ?? "[]",
);

process.on("uncaughtException", (error) => {
  diagnostics.log("uncaught_exception", { name: error?.name ?? "?" });
});
process.on("unhandledRejection", () => {
  diagnostics.log("unhandled_rejection");
});

if (testHooks?.userData) app.setPath("userData", testHooks.userData);

const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) {
  app.exit(0);
} else {
  start();
}

function start(): void {
  diagnostics.log("main_start");
  // Before `ready` and after `userData` is set: dumps go to its folder,
  // except on Windows, where they stay local beside the library.
  const crashDumps = localCrashDumpsDir(
    process.platform,
    process.env,
    Boolean(testHooks?.userData) && !testHooks?.localCrashDumps,
  );
  const logCrash = (event: string) => diagnostics.log(event);
  if (crashDumps) setCrashDumpsDir(crashDumps, app, logCrash);
  startCrashReporter(crashReporter, logCrash);
  // Off the startup path: it only reads and deletes old dumps.
  void pruneCrashDumps(app.getPath("crashDumps")).then((count) => {
    if (count > 0) diagnostics.log("crash_dumps_pruned", { count });
  });
  // #430: quits the exit watcher had to end since the last launch.
  const exitWatcherLog = join(app.getPath("userData"), EXIT_WATCHER_LOG);
  const forcedExits = takeForcedExits(exitWatcherLog);
  if (forcedExits > 0)
    diagnostics.log("exit_forced_last_run", { count: forcedExits });
  registerAppScheme();
  // Before any session exists: Linux spellcheck uses the bundled
  // dictionaries and never fetches (#100).
  installSpellcheckGuard();
  if (hidden && process.platform === "darwin") {
    app.setActivationPolicy("accessory");
    app.dock?.hide();
  }

  const appPath = app.getAppPath();
  const registry = new OpenDocRegistry();
  /** Remote images each window loaded one at a time (OF2 follow-up). */
  const remoteImageGrants = new RemoteImageGrants();
  /** The library opened read-only (too new, or a lock it can't write). */
  let libraryReadOnly = false;
  /** The open library's `meta.library_id` (whose backups the folder lists). */
  let libraryId: string | null = null;
  let ready = false;
  const pending: Array<{ args: string[]; cwd: string }> = [];

  const indexFanout = createIndexFanout({
    send: (rev, fromRev, changes) => {
      for (const id of windows.ids())
        windows
          .get(id)
          ?.webContents.send("index.changed", { rev, fromRev, changes });
    },
  });
  const storage = new StorageSupervisor({
    registry,
    start: (events) =>
      StorageClient.start(
        join(appPath, "worker.cjs"),
        { dir: libraryDir() },
        events,
      ).then((client) => {
        libraryReadOnly = Boolean(client.status.readOnly);
        libraryId = client.status.libraryId;
        diagnostics.log("storage_started", {
          readyMs: Math.round(client.timings.readyMs),
          readOnly: client.status.readOnly ?? "no",
        });
        return client;
      }),
    log: (event, fields) => diagnostics.log(event, fields),
    onIndexChanged: (rev, changes) => {
      indexFanout.changed(rev, changes);
      backups.noteChange();
    },
  });

  const quit = new QuitCoordinator({
    windowIds: () => windows.ids(),
    requestFlush: (windowId, requestId, reason) => {
      const window = windows.get(windowId);
      if (!window) throw new Error("window gone");
      window.webContents.send("app.flushRequested", { requestId, reason });
    },
    shutdownStorage: async (ms) => {
      const outcome = await storage.shutdown(ms);
      await quitTestHooks?.afterStorageShutdown();
      return outcome;
    },
    // `app.exit` skips electron-updater's own install-on-quit (P3.3). It
    // runs before the exit watcher is armed: an AppImage install copies the
    // new image and runs it, which can take longer than the watcher waits.
    beforeExit: () => {
      quitTestHooks?.beforeExit();
      updates?.beforeExit();
    },
    armExitWatcher: () =>
      armExitWatcher(
        spawn,
        exitWatcherCommand({
          platform: process.platform,
          pid: process.pid,
          delayMs: EXIT_BACKSTOP_MS,
          logPath: exitWatcherLog,
          spawnedAt: new Date(),
          env: process.env,
        }),
      ),
    exit: (code) => app.exit(code),
    now: () => performance.now(),
    setTimer: (ms, run) => {
      const timer = setTimeout(run, ms);
      return { cancel: () => clearTimeout(timer) };
    },
    mark: (mark, fields) => diagnostics.log(mark, fields),
  });

  const windows: WindowManager = new WindowManager(appPath, {
    onClosed: (windowId) => {
      menu.forget(windowId);
      popupGuard.forget(windowId);
      const released = registry.releaseWindow(windowId);
      handlers.closeWindow(windowId);
      // A share it was uploading is stopped, never left half-published.
      void sharing.handlers.closeWindow(released).catch(() => undefined);
      files.forgetWindow(windowId);
      quit.forgetWindow(windowId);
      pendingNotices.delete(windowId);
      if (quit.phase === "running")
        void storage
          .call("releaseOwner", { owner: ownerOf(windowId) })
          .catch(() => undefined);
    },
    onCloseRequested: (window: BrowserWindow) => {
      const id = window.id;
      if (quit.phase !== "running") {
        window.destroy();
        return;
      }
      void quit.flushWindows([id], "close").then((unanswered) => {
        diagnostics.log("window_close_flushed", { unanswered });
        if (!window.isDestroyed()) window.destroy();
      });
    },
    // A committed navigation (a same-origin reload, a router fallback) is
    // a new page: the old page's documents go to Closing, like a crash.
    onNewDocument: (windowId) => {
      const released = resetWindow(windowId, windowReset);
      if (released.length > 0)
        diagnostics.log("navigation_released", { count: released.length });
      // A reload mid-upload stops the share it was making.
      void sharing.handlers.closeWindow(released).catch(() => undefined);
    },
    onRendererGone: (window: BrowserWindow) => {
      // Architecture §6.2: the documents go to Closing. In-flight appends
      // died with the renderer; the worker forgets this owner. The window
      // keeps its own document (claimed again unless another window took
      // it meanwhile) for the reload.
      const id = window.id;
      resetWindow(id, windowReset);
      if (quit.phase !== "running" || window.isDestroyed()) return;
      const now = Date.now();
      const last = rendererReloads.get(id) ?? 0;
      if (now - last < 60_000) {
        diagnostics.log("renderer_gone_closed", { window: id });
        window.destroy();
        return;
      }
      rendererReloads.set(id, now);
      // The page says hello again.
      window.webContents.reload();
    },
  });
  const rendererReloads = new Map<number, number>();
  const windowReset: WindowResetDeps = {
    registry,
    forgetHello: (windowId) => handlers.forgetWindow(windowId),
    forgetFlush: (windowId) => quit.forgetWindow(windowId),
    releaseOwner: (windowId) => {
      void storage
        .call("releaseOwner", { owner: ownerOf(windowId) })
        .catch(() => undefined);
    },
    docOf: (windowId) => windows.docOf(windowId),
  };
  const isAppFocused = () => {
    const focused = BrowserWindow.getFocusedWindow();
    return focused !== null && windows.isOurs(focused.id);
  };

  // Settings (P2.9b): one window, main's preferences in `meta('prefs')`.
  const settingsWindow = new SettingsWindow(appPath, {
    zoomFactor: () => windows.zoomFactor(),
    onNewDocument: (windowId) => handlers.forgetWindow(windowId),
    onClosed: (windowId) => handlers.forgetWindow(windowId),
  });
  /** The update feed (P3.3), created on `ready`. */
  let updates: UpdateController | null = null;
  const openUpdatesPane = () => settingsWindow.open("updates");
  // Help › What's New (P3.4): the bundled release notes, no preload.
  const whatsNewWindow = new WhatsNewWindow({
    zoomFactor: () => windows.zoomFactor(),
  });
  const prefs = new PrefsStore({
    read: () => storage.call("readPrefs", {}),
    write: async (json) => {
      await storage.call("writePrefs", { json });
    },
    apply: (next, previous) => {
      if (previous) updates?.prefsChanged(previous.updates, next.updates);
      nativeTheme.themeSource = next.appearance;
      const factor = next.zoom / 100;
      windows.setZoomFactor(factor);
      settingsWindow.setZoomFactor(factor);
      settingsWindow.setBackground(nativeTheme.shouldUseDarkColors);
      whatsNewWindow.setZoomFactor(factor);
      whatsNewWindow.setBackground(nativeTheme.shouldUseDarkColors);
    },
    broadcast: (next) => {
      for (const id of windows.ids())
        windows.get(id)?.webContents.send("prefs.changed", next);
      settingsWindow.get()?.webContents.send("prefs.changed", next);
    },
    log: (event) => diagnostics.log(event),
  });

  // The readable backup folder (the mirror): Markdown in its own thread.
  const backupWorker = new BackupWorkerClient(
    join(appPath, "backup-worker.cjs"),
  );
  const backupFolder = () => {
    const chosen = prefs.backupFolder();
    return chosen
      ? { path: chosen, isDefault: false }
      : { path: defaultBackupDir(), isDefault: true };
  };
  const backups = createBackups({
    call: storage.call,
    fs: nodeBackupFs,
    render: (input) => backupWorker.render(input),
    stopRender: () => backupWorker.stop(),
    folder: () => backupFolder().path,
    isDefaultFolder: () => backupFolder().isDefault,
    libraryId: () => libraryId,
    readyFolder: () => prefs.backupFolderReady(),
    onProblemChange: () => void announceBackupHealth(),
    markReady: (folder) => void prefs.setBackupFolderReady(folder),
    now: () => Date.now(),
    log: (event, fields) => diagnostics.log(event, fields),
  });

  /** App health `backups_failing` (plan §5.5): what document windows show. */
  const backupHealth = async () => {
    const status = await backups.status();
    return status.problem
      ? {
          folder: displayPath(status.folder),
          lastBackup: status.lastBackup,
          problem: status.problem,
        }
      : null;
  };
  /**
   * Tells every document window, and shows the pill in one of them, once
   * a day (the day is kept in main's prefs, so a restart doesn't repeat it).
   */
  const announceBackupHealth = async () => {
    const health = await backupHealth().catch(() => null);
    for (const id of windows.ids())
      windows.get(id)?.webContents.send("app.backupHealthChanged", { health });
    if (!health) return;
    const today = localDay(new Date());
    if (prefs.backupsPillDay() === today) return;
    const window = windows.latest();
    if (!window) return;
    window.webContents.send("app.backupsPill", {});
    void prefs.setBackupsPillDay(today);
    diagnostics.log("backups_pill", { problem: health.problem });
  };

  // Export all…: its own Markdown thread, so a cancel never stops the mirror.
  const exportWorker = new BackupWorkerClient(
    join(appPath, "backup-worker.cjs"),
  );
  const exportAll = createExportAll({
    call: storage.call,
    fs: nodeBackupFs,
    render: (input) => exportWorker.render(input),
    stopRender: () => exportWorker.stop(),
    now: () => Date.now(),
    log: (event, fields) => diagnostics.log(event, fields),
  });

  const popupGuard = new PopupGuard();
  const menu = new AppMenu({
    // Never a document behind a focused Settings window (#216 review).
    focusedWindow: () =>
      menuTarget(
        BrowserWindow.getFocusedWindow(),
        (id) => windows.isOurs(id),
        () => windows.latest(),
      ),
    newWindow: () => windows.create(null),
    openSettings: () => settingsWindow.open(),
    checkForUpdates: () => {
      openUpdatesPane();
      void updates?.check();
    },
    restartToUpdate: () => {
      updates?.restart();
    },
    updateReady: () => updates?.ready() ?? false,
    openWhatsNew: () => whatsNewWindow.open(),
    sharing: SHARING,
    exportAll: (window) => void exportFromMenu(window),
  });

  /** Export all's folder picker (UX §5.4), over `parent` when there is one. */
  const pickExportFolder = async (parent: BrowserWindow | null) => {
    const options: Electron.OpenDialogOptions = {
      title: "Export All",
      buttonLabel: "Export",
      defaultPath: app.getPath("desktop"),
      properties: ["openDirectory", "createDirectory"],
    };
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  };

  /**
   * File › Export All… (UX §5.4): the picker over the window the menu acts
   * on, then progress to that window's pill until the export ends.
   */
  const exportFromMenu = async (window: BrowserWindow | null) => {
    const target = window && windows.isOurs(window.id) ? window : null;
    if (exportAll.status().running) {
      // One export at a time: say so rather than do nothing.
      const options: Electron.MessageBoxOptions = {
        type: "info",
        message: "An export is already running.",
        detail:
          "Its progress shows in the window or in Settings where it started.",
        buttons: ["OK"],
      };
      if (target) await dialog.showMessageBox(target, options);
      else await dialog.showMessageBox(options);
      return;
    }
    const started = await startExportAll({
      exports: exportAll,
      libraryDir: libraryDir(),
      pick: () => pickExportFolder(target),
      log: (event) => diagnostics.log(event),
    });
    if (started.problem) {
      const options: Electron.MessageBoxOptions = {
        type: "info",
        message:
          started.problem === "library"
            ? "Choose a folder outside TinyDocy's library."
            : "Choose a folder inside another folder, not the top of a disk.",
        buttons: ["OK"],
      };
      if (target) await dialog.showMessageBox(target, options);
      else await dialog.showMessageBox(options);
      return;
    }
    if (started.started && target) followExport(target.id);
  };

  /** Pills main keeps for a window until its page takes them (`app.takeNotice`). */
  const pendingNotices = new Map<number, { message: string; done: boolean }>();

  /**
   * The first document window once its page has loaded: the reinstall
   * sheet is attached to it, over the window's own skeleton.
   */
  const firstWindow = async (): Promise<BrowserWindow | null> => {
    for (let i = 0; i < 100 && !windows.latest(); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const window = windows.latest();
    if (window?.webContents.isLoading())
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          window.webContents.off("did-finish-load", done);
          resolve();
        };
        const timer = setTimeout(done, 10_000);
        window.webContents.once("did-finish-load", done);
      });
    return window;
  };

  /** The reinstall sheet (UX §5.1), over the first window. */
  const offerRestore = () =>
    offerReinstallRestore({
      // Asked over the first window, once its page is there.
      foreignBackups: async (declined) => {
        const found = await backups.foreignBackups(declined);
        if (found) await firstWindow();
        return found;
      },
      adopt: (paths) => backups.adopt(paths),
      call: storage.call,
      restore: (paths) =>
        backups.exclusiveRestore(() =>
          restoreFromBackup(paths, {
            fs: nodeFileOpsFs,
            inspect: (name, bytes) => backupWorker.inspect(name, bytes),
            call: storage.call,
            now: () => Date.now(),
            log: (event, fields) => diagnostics.log(event, fields),
          }),
        ),
      folder: () => displayPath(backupFolder().path),
      declined: () => prefs.backupAdoptDeclined(),
      decline: (libraries) => void prefs.addBackupAdoptDeclined(libraries),
      ask: async (question) => {
        const parent = await firstWindow();
        const options: Electron.MessageBoxOptions = {
          type: "question",
          message: question.message,
          detail: question.detail,
          buttons: [question.restore, question.decline],
          defaultId: 0,
          cancelId: 1,
        };
        const { response } = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options);
        return response === 0;
      },
      partlyFailed: async (message, detail) => {
        const parent = await firstWindow();
        const options: Electron.MessageBoxOptions = {
          type: "warning",
          message,
          detail,
          buttons: ["Show Files", "OK"],
          defaultId: 1,
          cancelId: 1,
        };
        const { response } = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options);
        if (response !== 0) return;
        diagnostics.log("folder_revealed");
        if (!testHooks?.externalOpenLogOnly)
          void shell.openPath(backupFolder().path);
      },
      notice: (message) => {
        const window = windows.latest();
        if (!window) return;
        pendingNotices.set(window.id, { message, done: true });
        window.webContents.send("app.notice", {});
      },
      day: (at) => shortDate(at),
      log: (event, fields) => diagnostics.log(event, fields),
    });

  /** The window File › Export All… started the running export from. */
  let exportWindowId: number | null = null;

  /**
   * Sends this export's progress to one window, 4 times a second, then its
   * result; stops when that export ends or another one starts.
   */
  const followExport = (windowId: number) => {
    const exportId = exportAll.status().id;
    exportWindowId = windowId;
    const send = () => {
      const { id, ...state } = exportAll.status();
      if (id !== exportId) return false;
      windows.get(windowId)?.webContents.send("app.exportProgress", {
        ...state,
        folder: state.folder === null ? null : displayPath(state.folder),
      });
      return state.running;
    };
    send();
    const timer = setInterval(() => {
      if (!send() || !windows.get(windowId)) clearInterval(timer);
    }, 250);
  };

  const files = createFileOps(
    electronFileOpsDeps(
      {
        call: storage.call,
        libraryDir: libraryDir(),
        log: (event, fields) => diagnostics.log(event, fields),
      },
      (windowId) => windows.get(windowId) ?? undefined,
    ),
  );
  // Sharing (P4.4a): owner calls through `net.fetch`, secrets sealed with
  // `safeStorage`, consent in a modal window main owns.
  const sealer = createSealer(
    (testHooks?.testSecrets && testSafeStorage) || safeStorage,
    process.platform,
  );
  const shareService = createShareService({
    fetch: (url, init) => net.fetch(url, init),
    call: storage.call,
    sealer,
    // Unused while sharing is off (no complete pair): every call is refused.
    server: SHARE_ENDPOINT?.server ?? SYNC_URL,
    linkHost: SHARE_ENDPOINT?.linkHost ?? DEFAULT_SHARE_HOST,
    schema: SHARE_CLIENT_SCHEMA,
    log: (event, fields) => diagnostics.log(event, fields),
  });
  // Images in live documents (P4.4d): uploads and downloads through
  // `net.fetch` with the share's token, which never leaves main.
  const shareAssets = createShareAssets({
    fetch: (url, init) => net.fetch(url, init),
    call: storage.call,
    connection: (docId) => shareService.connection(docId),
    onProgress: (docId, done, total) => {
      const holder = registry.holder(docId);
      if (holder !== undefined)
        windows
          .get(holder)
          ?.webContents.send("share.assetProgress", { docId, done, total });
    },
    log: (event, fields) => diagnostics.log(event, fields),
  });
  const consent = new ConsentBroker();
  const sharing = {
    consent,
    handlers: createShareHandlers({
      registry,
      call: storage.call,
      service: shareService,
      assets: shareAssets,
      enabled: SHARING,
      protection: () => sealer.protection(),
      askConsent: createAskConsent({
        appPath,
        broker: consent,
        parentOf: (windowId) => windows.get(windowId) ?? null,
        forget: (windowId) => handlers.forgetWindow(windowId),
      }),
      askPrompt: async (windowId, prompt) => {
        const parent = windows.get(windowId);
        const options = {
          type: "question" as const,
          message: prompt.message,
          detail: prompt.detail,
          buttons: prompt.buttons,
          defaultId: prompt.defaultId ?? prompt.buttons.length - 1,
          cancelId: prompt.buttons.length - 1,
          noLink: true,
        };
        const answer = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options);
        return answer.response;
      },
      notifyStopped: (docId) => {
        const holder = registry.holder(docId);
        if (holder !== undefined)
          windows.get(holder)?.webContents.send("share.stopped", { docId });
      },
      log: (event, fields) => diagnostics.log(event, fields),
      holdFirstJoinSync: joinSyncHold ?? undefined,
    }),
  };

  const handlers = createDocHandlers({
    registry,
    remoteImages: remoteImageGrants,
    exemptAuthority: testHooks?.remoteImagesAllowHost,
    sharing,
    shareHost: SHARE_ENDPOINT?.linkHost,
    beforeLibrary: (windowId, channel, args) =>
      sharing.handlers.beforeLibrary(windowId, channel, args),
    libraryDown: libraryDown ?? undefined,
    files,
    call: storage.call,
    focusWindow: (windowId) => windows.focus(windowId),
    windowDoc: (windowId) => windows.docOf(windowId),
    openLink: (windowId, url) => {
      const contents = windows.get(windowId)?.webContents;
      // The IPC sender check already proved the top app frame sent it.
      return contents ? openExternally(contents.id, url, true) : false;
    },
    onFlushed: (windowId, requestId) =>
      quit.confirmFlushed(windowId, requestId),
    onMenuState: (windowId, state) => menu.setState(windowId, state),
    settings: createSettingsServices({
      call: storage.call,
      libraryDir,
      readOnly: () => libraryReadOnly || storage.state === "degraded",
      prefs,
      openSettings: (pane) => settingsWindow.open(pane),
      openWhatsNew: () => whatsNewWindow.open(),
      log: (event) => diagnostics.log(event),
      backups,
      backupFolder,
      setBackupFolder: (path) =>
        prefs.setBackupFolder(path === defaultBackupDir() ? null : path),
      pickFolder: async (current) => {
        const options: Electron.OpenDialogOptions = {
          title: "Choose a Backup Folder",
          buttonLabel: "Choose",
          defaultPath: current,
          properties: ["openDirectory", "createDirectory"],
        };
        const parent = settingsWindow.get();
        const result =
          parent && !parent.isDestroyed()
            ? await dialog.showOpenDialog(parent, options)
            : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      pickBackupFiles: async (folder) => {
        const options: Electron.OpenDialogOptions = {
          title: "Restore from Backup",
          buttonLabel: "Restore",
          defaultPath: folder,
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "TinyDocy backup", extensions: ["tinydoc"] }],
        };
        const parent = settingsWindow.get();
        const result =
          parent && !parent.isDestroyed()
            ? await dialog.showOpenDialog(parent, options)
            : await dialog.showOpenDialog(options);
        return result.canceled ? null : result.filePaths;
      },
      exports: exportAll,
      pickExportFolder: () => pickExportFolder(settingsWindow.get()),
      restore: (paths) =>
        restoreFromBackup(paths, {
          fs: nodeFileOpsFs,
          inspect: (name, bytes) => backupWorker.inspect(name, bytes),
          call: storage.call,
          now: () => Date.now(),
          log: (event, fields) => diagnostics.log(event, fields),
        }),
    }),
    updates: {
      status: () => requireUpdates().status(),
      check: () => void requireUpdates().check(),
      download: () => void requireUpdates().download(),
      restart: () => requireUpdates().restart(),
      openDownloadPage: (windowId) => {
        const contents =
          settingsWindow.get()?.id === windowId
            ? settingsWindow.get()?.webContents
            : windows.get(windowId)?.webContents;
        // The IPC sender check already proved the top app frame sent it.
        return contents
          ? openExternally(contents.id, DOWNLOAD_PAGE_URL, true)
          : false;
      },
    },
    // Settings › Page reset the documents' own widths (preferences §5.8).
    docWidthsChanged: () => {
      for (const id of windows.ids())
        windows.get(id)?.webContents.send("view.widthsChanged", {});
    },
    popupMenu: (windowId, x, y) => {
      const window = windows.get(windowId);
      // The page sends CSS px; the menu pops in window points (zoom).
      const zoom = windows.zoomFactor();
      if (window && popupGuard.allow(windowId, window.isFocused()))
        menu.popup(window, Math.round(x * zoom), Math.round(y * zoom));
      else diagnostics.log("popup_refused");
    },
    openWindow: async (windowId, docId) => {
      const outcome = await openDocFromLink(docId, {
        ...linkDeps,
        probeLimiter: openWindowProbeLimiter,
        limiter: openWindowLimiter,
        budgetKey: windowId,
      });
      return outcome === "opened" || outcome === "focused";
    },
    log: (event, fields) => diagnostics.log(event, fields),
    onContentWrite: () => backups.noteChange(),
    onboardingOff: testHooks?.onboardingOff === true,
    appVersion: () => app.getVersion(),
    ...(testHooks?.notesVersions
      ? { notesVersions: () => testHooks?.notesVersions ?? [] }
      : {}),
    takeNotice: (windowId) => {
      const notice = pendingNotices.get(windowId) ?? null;
      pendingNotices.delete(windowId);
      return notice;
    },
    // Only the window the export was started from (File › Export All…).
    windowExport: {
      cancel: (windowId) => {
        if (windowId === exportWindowId) exportAll.cancel();
      },
      show: async (windowId) => {
        if (windowId !== exportWindowId) return false;
        const { folder } = exportAll.status();
        if (!folder) return false;
        diagnostics.log("reveal", { target: "export_all" });
        if (!testHooks?.externalOpenLogOnly) shell.showItemInFolder(folder);
        return true;
      },
    },
    backupHealth,
    revealBackup: async (windowId, docId) => {
      const found = await backups.mirrorDoc(docId);
      if (found.gone) return "gone";
      if (found.path) {
        diagnostics.log("reveal", { target: "backup" });
        if (!testHooks?.externalOpenLogOnly) shell.showItemInFolder(found.path);
        return "shown";
      }
      // No file, but the folder is fine (one file failed): a plain pill.
      if (!found.problem) return "failed";
      // UX §5.6 "Backups failing": a sheet over the window.
      const window = windows.get(windowId);
      const options: Electron.MessageBoxOptions = {
        type: "info",
        message: `“${found.title || "Untitled"}” has no backup file yet.`,
        detail: "Backups aren't being written right now.",
        buttons: ["Open Settings", "OK"],
        defaultId: 1,
        cancelId: 1,
      };
      const { response } =
        window && !window.isDestroyed()
          ? await dialog.showMessageBox(window, options)
          : await dialog.showMessageBox(options);
      if (response === 0) settingsWindow.open("storage");
      return "no_file";
    },
    appFocused: isAppFocused,
    showDocument: (windowId, docId) => windows.setDoc(windowId, docId),
    sendRenameRequest: (windowId, request) => {
      const contents = windows.get(windowId)?.webContents;
      if (!contents) return false;
      contents.send("doc.renameRequested", request);
      return true;
    },
  });

  /** Update calls arrive only after `ready`, which created the controller. */
  const requireUpdates = (): UpdateController => {
    if (!updates) throw new Error("updates not started");
    return updates;
  };

  const focusOrCreate = () => {
    const window = windows.latest();
    if (window) windows.focus(window.id);
    else windows.create(null);
  };

  /**
   * Does the library have this document? A read-only storage check: nothing
   * is claimed, so it can never make a window's own doc.open fail with
   * already_open (N3). A failure means storage can't tell.
   */
  const docExists = async (docId: string): Promise<DocExists> => {
    try {
      return (await storage.call("exists", { docId })) ? "yes" : "no";
    } catch {
      return "unknown";
    }
  };

  const deepLinkLimiter = new FixedWindowLimiter(
    DEEP_LINK_WINDOWS,
    DEEP_LINK_WINDOW_MS,
  );
  const deepLinkProbeLimiter = new FixedWindowLimiter(
    DEEP_LINK_PROBES,
    DEEP_LINK_WINDOW_MS,
  );
  // "Open in New Window" from the library (`app.openWindow`): the same
  // checks as a link, with budgets of its own, per asking window, so
  // neither path (nor one window) can use up another's.
  const openWindowMs = testHooks?.rateWindowMs ?? DEEP_LINK_WINDOW_MS;
  const openWindowLimiter = new FixedWindowLimiter(
    DEEP_LINK_WINDOWS,
    openWindowMs,
  );
  const openWindowProbeLimiter = new FixedWindowLimiter(
    DEEP_LINK_PROBES,
    openWindowMs,
  );

  const linkDeps = {
    registry,
    isOurs: (windowId: number) => windows.isOurs(windowId),
    focus: (windowId: number) => windows.focus(windowId),
    create: (id: string) => windows.create(id),
    discard: (windowId: number) => windows.get(windowId)?.destroy(),
    docExists,
    log: (event: string, fields?: Record<string, number>) =>
      diagnostics.log(event, fields),
  };

  const openDoc = async (docId: string): Promise<void> => {
    const outcome = await openDocFromLink(docId, {
      ...linkDeps,
      probeLimiter: deepLinkProbeLimiter,
      limiter: deepLinkLimiter,
    });
    // A link that opened nothing still brings the app forward.
    if (outcome !== "opened" && outcome !== "focused") focusOrCreate();
  };

  const route = async (intents: LaunchIntent[]): Promise<void> => {
    for (const intent of intents) {
      if (intent.kind === "openDoc") await openDoc(intent.docId);
      else if (intent.kind === "openFile") {
        // Open With, a Dock drop or argv: an import job for the frontmost
        // window, which takes it when it starts or on the nudge (P2.8b).
        diagnostics.log("open_file_accepted", { type: intent.type });
        const window = windows.latest() ?? windows.create(null);
        windows.focus(window.id);
        await files.offer(window.id, [intent.path]);
        window.webContents.send("import.requested", {});
      } else if (intent.kind === "openShare" && SHARING) {
        // Join (P4.5): confirm, check the link, record it, then open it.
        const window = windows.latest() ?? windows.create(null);
        windows.focus(window.id);
        const joined = await sharing.handlers.join(
          window.id,
          fromDeepLink(intent.link),
        );
        if (joined.ok) await openDoc(joined.value.docId);
      } else focusOrCreate();
    }
  };

  const isFile = (path: string) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };

  /**
   * Filters and routes one set of arguments. `accepted` is how many passed
   * the filter; `routed` settles once each has been opened or refused.
   */
  const handleArgs = (
    args: string[],
    cwd: string,
  ): { accepted: number; routed: Promise<void> } => {
    if (!ready) {
      pending.push({ args, cwd });
      return { accepted: 0, routed: Promise.resolve() };
    }
    const { intents, refused } = parseLaunchArgs(args, {
      cwd,
      isFile,
      shareHost: SHARE_ENDPOINT?.linkHost,
    });
    if (refused > 0) diagnostics.log("argv_refused", { count: refused });
    diagnostics.log("argv_accepted", { count: intents.length });
    return {
      accepted: intents.length,
      routed: route(intents).catch(() => {
        diagnostics.log("route_failed");
      }),
    };
  };

  app.on("will-finish-launching", () => {
    app.on("open-file", (event, path) => {
      event.preventDefault();
      handleArgs([path], process.cwd());
    });
    app.on("open-url", (event, url) => {
      event.preventDefault();
      handleArgs([url], process.cwd());
    });
  });

  app.on("second-instance", (_event, argv, workingDirectory) => {
    diagnostics.log("second_instance");
    const { accepted } = handleArgs(
      userArgs(argv, Boolean(process.defaultApp)),
      workingDirectory,
    );
    // A second launch with nothing (or only refused things) to open.
    if (accepted === 0) focusOrCreate();
  });

  app.on("before-quit", (event) => {
    if (quit.phase === "exiting") return;
    // Main owns quitting: hold it until every window flushed (or 3 s) and
    // the worker checkpointed (or 2 s). Re-entrant calls are ignored.
    event.preventDefault();
    backups.stop();
    exportAll.cancel();
    void quit.quit();
  });

  const appFocus = createAppFocus({
    isFocused: isAppFocused,
    broadcast: (focused) => {
      for (const id of windows.ids())
        windows.get(id)?.webContents.send("app.focusChanged", { focused });
    },
  });
  app.on("browser-window-focus", () => appFocus.changed());
  app.on("browser-window-blur", () => appFocus.changed());

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (ready && windows.ids().length === 0) windows.create(null);
  });

  app.whenReady().then(async () => {
    diagnostics.log("app_ready");
    // The flag is on but sharing has no server and link host to pair.
    if (SHARING_FLAG && !SHARE_ENDPOINT)
      diagnostics.log("share_endpoint_missing");
    installAppProtocol({
      rendererDir: join(appPath, "renderer"),
      assetsDir: join(libraryDir(), ASSETS_DIR),
      syncUrl: SYNC_URL,
      runtimeStyleHashes: RUNTIME_STYLE_HASHES,
      remoteImages: {
        holds: (docId, windowId) => registry.holds(docId, windowId),
        grants: remoteImageGrants,
        consent: (docId) => storage.call("remoteImages", { docId }),
        fetch: limitFetches((src) =>
          fetchImageBytes(src, {
            maxBytes: MAX_ASSET_BYTES,
            timeoutMs: REMOTE_IMAGE_TIMEOUT_MS,
            exemptAuthority: testHooks?.remoteImagesAllowHost,
          }),
        ),
        exemptAuthority: testHooks?.remoteImagesAllowHost,
        windowOf: (webContentsId) =>
          windows
            .ids()
            .find((id) => windows.get(id)?.webContents.id === webContentsId) ??
          null,
        log: (event, fields) => diagnostics.log(event, fields),
      },
    });
    hardenSession();
    menu.install();
    installIpc(handlers, {
      windows,
      isSettings: (windowId) => settingsWindow.isOurs(windowId),
      isConsent: (windowId) => consent.isConsentWindow(windowId),
    });
    updates = createUpdates({
      prefs: () => prefs.get().updates,
      broadcast: (status) => {
        settingsWindow.get()?.webContents.send("update.changed", status);
        menu.refresh();
      },
      onReady: (version) => {
        // One pill per launch, in the window in front (UX §5.7).
        const window = windows.latest();
        window?.webContents.send("update.ready", { version });
      },
      quit: () => app.quit(),
    });
    const storageReady = storage.start();
    // Checks start once the channel preference is known.
    void storageReady
      .then(() => prefs.load())
      // UX §5.1: offer another library's backups before this library's
      // first pass claims the folder (its date is still theirs then).
      .then(() => (libraryReadOnly ? false : offerRestore()))
      .catch((error: unknown) => {
        diagnostics.log("reinstall_failed", {
          name: error instanceof Error ? error.name : "?",
        });
        return false;
      })
      .then(() => backups.start())
      .catch(() => undefined)
      .then(() => {
        if (!testHooks?.updateManualOnly) updates?.start();
      });
    // A share left pending by a quit or crash is never published (plan
    // §5.4): stop it on the server and forget it.
    if (SHARING)
      void storageReady
        .then(() => shareService.recoverPending())
        .then((count) => {
          if (count > 0) diagnostics.log("share_pending_recovered", { count });
        })
        .catch(() => diagnostics.log("share_pending_recovery_failed"));
    if (app.isPackaged && process.platform === "win32")
      // `"…\TinyDocy.exe" -- "%1"`: the link is always last and after
      // `--`, so it can never be read as a switch (SEC-001).
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [
        "--",
      ]);

    // The first launch's own arguments, plus any macOS open-file /
    // open-url that arrived before ready, decide the first window(s); a
    // window with no document opens only if none of them made one. A plain
    // launch opens its window at once; a deep link waits for storage to
    // confirm the document exists (SEC-005).
    ready = true;
    const routed = [
      handleArgs(
        userArgs(process.argv, Boolean(process.defaultApp)),
        process.cwd(),
      ).routed,
      ...pending.splice(0).map(({ args, cwd }) => handleArgs(args, cwd).routed),
    ];
    await Promise.all(routed);
    if (windows.ids().length === 0) windows.create(null);

    // Installer smoke (CI): start, show the first window, open the library,
    // then quit through the normal path and exit 0.
    if (testHooks?.quitAfterReady) {
      const first = windows.latest();
      const shown = new Promise<void>((resolve) => {
        if (!first) resolve();
        else first.webContents.once("did-finish-load", () => resolve());
      });
      void Promise.all([storageReady, shown]).then(() => {
        diagnostics.log("self_test_ready", { storage: storage.state });
        setTimeout(() => app.quit(), 1000);
      });
    }
  });
}
