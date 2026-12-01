/**
 * The update flow in main (P3.3; UX §5.7, preferences rows 22–23, test
 * strategy §4.1 and §5.5). Electron-free: `updater-electron.ts` hands it
 * electron-updater, and a unit test hands it a fake.
 *
 * **Channel rule (S3 table).** The person's choice, if any, goes through
 * electron-updater's `channel` setter (`latest` or `beta`), which turns
 * `allowDowngrade` on as a side effect. No choice: the setter is never
 * called; the provider's options carry the computed default. Either way
 * `allowDowngrade = false` is the **last assignment before every check**,
 * so switching Beta → Stable never installs an older stable build.
 *
 * **Downloads are ours.** electron-updater's `autoDownload` stays off:
 * a check that finds an update downloads it only in `in-app` mode with
 * `updates.auto` on. With it off, [Download and Install] checks again
 * first, so a rollout halted since the last check downloads nothing.
 *
 * **Halt.** A check that no longer finds the downloaded version (the feed
 * set `stagingPercentage: 0`, or pulled it) forgets the download: it
 * isn't installed at quit.
 *
 * **Install.** Never an automatic restart. Main's quit path ends in
 * `app.exit()`, which skips the `quit` event electron-updater installs
 * from, so main calls {@link UpdateController.beforeExit} on the way out:
 * a downloaded update installs at quit when `updates.auto` is on, and
 * always after [Restart Now], which also relaunches.
 */
import type { UpdatePrefs } from "../../shared/prefs-contract";
import {
  type ArchNote,
  defaultChannel,
  refusalKind,
  type UpdateChannel,
  type UpdateMode,
  type UpdateStatus,
} from "../../shared/update-contract";

/** What the controller uses of electron-updater's `AppUpdater`. */
export type UpdaterPort = {
  channel: string | null;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
  } | null>;
  downloadUpdate(): Promise<unknown>;
  /** BaseUpdater's `(isSilent, isForceRunAfter)`; MacUpdater takes none. */
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  onProgress(listener: (percent: number) => void): void;
};

export type UpdateControllerDeps = {
  mode: UpdateMode;
  /** Null exactly when `mode` is `off`. */
  updater: UpdaterPort | null;
  version: string;
  platform: NodeJS.Platform;
  archNote: ArchNote;
  prefs: () => UpdatePrefs;
  now: () => number;
  setTimer: (ms: number, run: () => void) => { cancel: () => void };
  /** Every status change, for the Settings window. */
  broadcast: (status: UpdateStatus) => void;
  /** A download finished: the pill (once per launch) and the menu item. */
  onReady: (version: string) => void;
  /** Quits through main's normal path (flush every window first). */
  quit: () => void;
  log: (event: string, fields?: Record<string, string | number>) => void;
};

/** The first automatic check waits for the launch to settle. */
export const FIRST_CHECK_DELAY_MS = 60_000;
/** Then one check every 4 hours. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** electron-updater's channel name for ours. */
export const UPDATER_CHANNEL: Record<UpdateChannel, string> = {
  stable: "latest",
  beta: "beta",
};

export class UpdateController {
  private phase: UpdateStatus["phase"] = "idle";
  private available: string | null = null;
  private percent: number | null = null;
  private checkedAt: number | null = null;
  private failed: UpdateStatus["failed"] = null;
  private refusal: UpdateStatus["refusal"] = null;
  /** The version downloaded and ready to install, or null. */
  private downloaded: string | null = null;
  private restartRequested = false;
  private readyAnnounced = false;
  private timer: { cancel: () => void } | null = null;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: UpdateControllerDeps) {
    deps.updater?.onProgress((percent) => {
      if (this.phase !== "downloading") return;
      const next = Math.max(0, Math.min(100, Math.round(percent)));
      if (next === this.percent) return;
      this.percent = next;
      this.emit();
    });
  }

  /** The channel in effect: the person's choice, else the computed one. */
  channel(): UpdateChannel {
    return this.deps.prefs().channel ?? defaultChannel(this.deps.version);
  }

  status(): UpdateStatus {
    const chosen = this.deps.prefs().channel;
    return {
      mode: this.deps.mode,
      phase: this.phase,
      version: this.deps.version,
      available: this.available,
      percent: this.phase === "downloading" ? (this.percent ?? 0) : null,
      checkedAt: this.checkedAt,
      channel: this.channel(),
      channelChosen: chosen !== null,
      failed: this.failed,
      refusal: this.refusal,
      archNote: this.deps.archNote,
    };
  }

  /**
   * The feed provider refused the manifest it fetched (a reason from
   * `manifest-signature.ts`, `foreign_file`, `too_large`); the check that
   * asked fails right after, and the status says which kind.
   */
  noteRefusal(reason: string): void {
    this.refusal = refusalKind(reason);
  }

  /** Is an update downloaded and waiting (the Restart to Update item)? */
  ready(): boolean {
    return this.downloaded !== null;
  }

  /** Starts the automatic checks (none when `off`). */
  start(): void {
    if (this.deps.mode === "off" || this.timer) return;
    this.deps.log("update_feed", { mode: this.deps.mode });
    this.schedule(FIRST_CHECK_DELAY_MS);
  }

  stop(): void {
    this.timer?.cancel();
    this.timer = null;
  }

  private schedule(ms: number): void {
    this.timer?.cancel();
    this.timer = this.deps.setTimer(ms, () => {
      this.timer = null;
      void this.check().finally(() => this.schedule(CHECK_INTERVAL_MS));
    });
  }

  /** Check for Updates (Settings, the menu) and the timer. */
  check(): Promise<void> {
    if (!this.deps.updater) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.runCheck(this.deps.updater).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** [Download and Install] with `updates.auto` off, and [Try Again]. */
  download(): Promise<void> {
    if (!this.deps.updater || this.deps.mode !== "in-app")
      return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.runCheck(this.deps.updater, true).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** [Restart Now]: quit through the normal path, install, relaunch. */
  restart(): boolean {
    if (this.downloaded === null || this.deps.mode !== "in-app") return false;
    this.restartRequested = true;
    this.deps.log("update_restart");
    this.deps.quit();
    return true;
  }

  /**
   * A preference changed: turning `auto` on downloads what was found, and
   * a new channel is used from the next check (which starts now).
   */
  prefsChanged(previous: UpdatePrefs, next: UpdatePrefs): void {
    if (previous.channel !== next.channel) {
      this.emit();
      if (this.deps.mode !== "off") void this.check();
      return;
    }
    if (previous.auto === next.auto) return;
    // Squirrel.Mac, once it holds an update, installs at quit regardless.
    if (this.deps.updater) this.deps.updater.autoInstallOnAppQuit = next.auto;
    if (next.auto && this.phase === "available") void this.download();
    this.emit();
  }

  /**
   * Main is exiting (every window flushed, storage closed). Installs a
   * downloaded update when `auto` is on or Restart Now asked; relaunches
   * only for Restart Now.
   */
  beforeExit(): void {
    const updater = this.deps.updater;
    if (!updater || this.downloaded === null) return;
    if (!this.restartRequested && !this.deps.prefs().auto) return;
    this.deps.log("update_install", {
      relaunch: this.restartRequested ? 1 : 0,
    });
    try {
      if (this.deps.platform === "darwin") {
        // Squirrel.Mac installs at quit by itself once it has the update
        // (autoInstallOnAppQuit); quitAndInstall also relaunches.
        if (this.restartRequested) updater.quitAndInstall();
      } else updater.quitAndInstall(true, this.restartRequested);
    } catch {
      this.deps.log("update_install_failed");
    }
  }

  private applyChannel(updater: UpdaterPort): void {
    const chosen = this.deps.prefs().channel;
    if (chosen !== null) {
      updater.channel = UPDATER_CHANNEL[chosen];
      updater.allowPrerelease = chosen === "beta";
    }
    // The setter turned allowDowngrade on: this is the last assignment
    // before the check (S3 row 6a; the negative control installed 0.0.0).
    updater.allowDowngrade = false;
  }

  private async runCheck(
    updater: UpdaterPort,
    downloadRequested = false,
  ): Promise<void> {
    const before = this.phase;
    this.phase = "checking";
    this.failed = null;
    this.refusal = null;
    this.emit();
    let found: string | null;
    try {
      updater.autoDownload = false;
      this.applyChannel(updater);
      const result = await updater.checkForUpdates();
      found = result?.isUpdateAvailable ? result.updateInfo.version : null;
    } catch {
      this.deps.log("update_check_failed");
      this.checkedAt = this.deps.now();
      this.phase = "error";
      this.failed = "check";
      // A failed check keeps what is already downloaded.
      if (this.downloaded !== null && before === "downloaded")
        this.phase = "downloaded";
      this.emit();
      return;
    }
    this.checkedAt = this.deps.now();
    if (found === null) {
      if (this.downloaded !== null) {
        // Halted or pulled since the download: don't install it.
        this.deps.log("update_withdrawn");
        updater.autoInstallOnAppQuit = false;
        this.downloaded = null;
      }
      this.available = null;
      this.phase = "up-to-date";
      this.emit();
      return;
    }
    this.available = found;
    if (this.downloaded === found) {
      this.phase = "downloaded";
      this.emit();
      return;
    }
    const auto = this.deps.prefs().auto;
    if (this.deps.mode !== "in-app" || (!auto && !downloadRequested)) {
      this.phase = "available";
      this.emit();
      return;
    }
    await this.runDownload(updater, found);
  }

  private async runDownload(
    updater: UpdaterPort,
    version: string,
  ): Promise<void> {
    this.phase = "downloading";
    this.percent = 0;
    this.downloaded = null;
    this.emit();
    try {
      updater.autoInstallOnAppQuit = this.deps.prefs().auto;
      await updater.downloadUpdate();
    } catch {
      this.deps.log("update_download_failed");
      this.phase = "error";
      this.failed = "download";
      this.percent = null;
      this.emit();
      return;
    }
    this.downloaded = version;
    this.phase = "downloaded";
    this.percent = null;
    this.deps.log("update_downloaded");
    this.emit();
    if (!this.readyAnnounced) {
      this.readyAnnounced = true;
      this.deps.onReady(version);
    }
  }

  private emit(): void {
    this.deps.broadcast(this.status());
  }
}
