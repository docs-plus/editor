/**
 * Main's preferences (P2.9b; preferences design §4.1 "Instant apply",
 * §5.2): `meta('prefs')` in the library, read once storage is ready and
 * written on every change. Electron-free, so a unit test drives it; main
 * passes how to read, write, apply and broadcast.
 *
 * - A change applies and is broadcast at once (every window updates live),
 *   then is written. A failed write (a read-only library) keeps the change
 *   for this run and is logged; nothing is thrown at the caller.
 * - Writes run one at a time, in order, so the last change wins on disk.
 * - Until storage answers, the defaults apply.
 */
import {
  DEFAULT_PREFS,
  type DesktopPrefs,
  MAX_DECLINED_LIBRARIES,
  type MainPrefs,
  mergePrefs,
  type PrefsPatch,
  parseBackupFolder,
  parseDeclinedLibraries,
  parsePrefs,
} from "../shared/prefs-contract";

export type PrefsStoreDeps = {
  read: () => Promise<string | null>;
  write: (json: string) => Promise<void>;
  /** Applies them in main (theme, zoom); `previous` is null on load. */
  apply: (prefs: DesktopPrefs, previous: DesktopPrefs | null) => void;
  /** Tells every window (`prefs.changed`). */
  broadcast: (prefs: DesktopPrefs) => void;
  log: (event: string) => void;
};

export class PrefsStore {
  private stored: string | null = null;
  private prefs: DesktopPrefs = { ...DEFAULT_PREFS };
  private writes: Promise<void> = Promise.resolve();
  private loaded = false;
  /** Changes made before storage answered; written on load. */
  private pendingPatch: (PrefsPatch & MainPrefs) | null = null;

  constructor(private readonly deps: PrefsStoreDeps) {}

  get(): DesktopPrefs {
    return this.prefs;
  }

  /** Reads `meta('prefs')`; a failure keeps the defaults. */
  async load(): Promise<DesktopPrefs> {
    try {
      this.stored = await this.deps.read();
    } catch {
      this.deps.log("prefs_read_failed");
    }
    // A change made before storage answered wins over what was stored.
    const pending = this.pendingPatch;
    this.pendingPatch = null;
    this.loaded = true;
    if (pending) this.stored = mergePrefs(this.stored, pending);
    const previous = this.prefs;
    this.prefs = parsePrefs(this.stored);
    this.deps.apply(this.prefs, null);
    if (JSON.stringify(previous) !== JSON.stringify(this.prefs))
      this.deps.broadcast(this.prefs);
    if (pending && this.stored !== null) void this.queueWrite(this.stored);
    return this.prefs;
  }

  async set(patch: PrefsPatch): Promise<DesktopPrefs> {
    const previous = this.prefs;
    const json = mergePrefs(this.stored, patch);
    this.stored = json;
    this.prefs = parsePrefs(json);
    this.deps.apply(this.prefs, previous);
    this.deps.broadcast(this.prefs);
    if (!this.loaded) {
      // Storage isn't ready: remember the change and write it on load.
      this.pendingPatch = { ...this.pendingPatch, ...patch };
      return this.prefs;
    }
    await this.queueWrite(json);
    return this.prefs;
  }

  /** The backup folder the person chose, or null for the default (main only). */
  backupFolder(): string | null {
    return parseBackupFolder(this.stored);
  }

  /**
   * Stores the backup folder main's picker returned (null: the default).
   * Never broadcast: no window holds it. Before storage answers it is kept
   * for this run, like any early change.
   */
  async setBackupFolder(path: string | null): Promise<void> {
    // A new choice starts over: its first pass writes the manifest.
    await this.setMain({ backupFolder: path, backupFolderReady: null });
  }

  /** The chosen folder a pass has written its manifest to (main only). */
  backupFolderReady(): string | null {
    return parseBackupFolder(this.stored, "backupFolderReady");
  }

  async setBackupFolderReady(path: string | null): Promise<void> {
    await this.setMain({ backupFolderReady: path });
  }

  /** The day the backups-failing pill last showed (once a day, plan §5.5). */
  backupsPillDay(): string | null {
    return parseBackupFolder(this.stored, "backupsPillDay");
  }

  async setBackupsPillDay(day: string): Promise<void> {
    await this.setMain({ backupsPillDay: day });
  }

  /** The other libraries the reinstall sheet already offered. */
  backupAdoptDeclined(): string[] {
    return parseDeclinedLibraries(this.stored);
  }

  /** Adds `libraries` to that list (the oldest drop off past the cap). */
  async addBackupAdoptDeclined(libraries: readonly string[]): Promise<void> {
    const merged = [
      ...new Set([...this.backupAdoptDeclined(), ...libraries]),
    ].slice(-MAX_DECLINED_LIBRARIES);
    await this.setMain({ backupAdoptDeclined: merged });
  }

  private async setMain(patch: MainPrefs): Promise<void> {
    this.stored = mergePrefs(this.stored, patch);
    if (!this.loaded) {
      this.pendingPatch = { ...this.pendingPatch, ...patch };
      return;
    }
    await this.queueWrite(this.stored);
  }

  private queueWrite(json: string): Promise<void> {
    this.writes = this.writes
      .then(() => this.deps.write(json))
      .catch(() => this.deps.log("prefs_write_failed"));
    return this.writes;
  }
}
