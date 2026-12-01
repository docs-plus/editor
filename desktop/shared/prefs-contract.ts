/**
 * The preferences main owns on desktop (preferences design §2.1 rows 1, 2
 * and "Last Settings pane"; §5.2): stored as JSON in the library's
 * `meta('prefs')`, read and written only through main (`prefs.get`,
 * `prefs.set`, broadcast as `prefs.changed`). Main applies them itself:
 * `appearance` through `nativeTheme.themeSource` (the renderer follows the
 * OS colour scheme it then reports), `zoom` through each window's zoom
 * factor.
 *
 * Reads are forgiving (§5.2 "Reads"): a missing or invalid field reads its
 * default, an unknown field is ignored. Writes are a validated patch.
 *
 * No runtime imports (desktop/shared rule, architecture §3.3).
 */

export const PREFS_SCHEMA_VERSION = 1;

export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];

/** Chromium's own steps; below 75 % chrome text drops under 7 px (C4). */
export const ZOOM_LEVELS = [75, 80, 90, 100, 110, 125, 150, 175, 200] as const;
export type ZoomLevel = (typeof ZOOM_LEVELS)[number];

/** Settings panes (UX §7). Updates arrives with P3.3. */
export const SETTINGS_PANES = [
  "general",
  "page",
  "writing",
  "storage",
  "about",
] as const;
export type SettingsPane = (typeof SETTINGS_PANES)[number];

export interface DesktopPrefs {
  v: number;
  appearance: Appearance;
  zoom: ZoomLevel;
  settingsPane: SettingsPane;
}

export const DEFAULT_PREFS: Readonly<DesktopPrefs> = Object.freeze({
  v: PREFS_SCHEMA_VERSION,
  appearance: "system",
  zoom: 100,
  settingsPane: "general",
});

/** A write: any subset of the fields a person can change. */
export type PrefsPatch = Partial<Omit<DesktopPrefs, "v">>;

/**
 * Preferences only main reads or writes (preferences design §2.1 row 21):
 * stored in the same `meta('prefs')` JSON, never in {@link DesktopPrefs},
 * so no window is sent them and no `prefs.set` can change them. The
 * backup folder is set only from main's native picker (`backup.chooseFolder`).
 */
export type MainPrefs = {
  /** An absolute path main checked when it was chosen; null: the default. */
  backupFolder?: string | null;
  /**
   * The chosen backup folder a pass has written its manifest to. Without
   * the manifest there later, the folder reads as missing (an unplugged
   * drive's empty mount point) instead of being filled again.
   */
  backupFolderReady?: string | null;
  /** The local day (`YYYY-MM-DD`) the "Backups aren't being written" pill last showed. */
  backupsPillDay?: string | null;
  /**
   * The other libraries whose backups the reinstall sheet already offered
   * (declined with "Start Empty" / "Not Now", or restored), so it doesn't
   * ask about them again. At most {@link MAX_DECLINED_LIBRARIES}.
   */
  backupAdoptDeclined?: string[];
};

/** Longest stored backup folder path; longer reads as the default. */
export const MAX_BACKUP_FOLDER_LENGTH = 4096;

/** Library ids the reinstall sheet remembers; the oldest go first. */
export const MAX_DECLINED_LIBRARIES = 50;

/** The reinstall sheet's answered libraries (`backupAdoptDeclined`). */
export function parseDeclinedLibraries(json: string | null): string[] {
  try {
    const raw: unknown = json === null ? null : JSON.parse(json);
    const value =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>).backupAdoptDeclined
        : null;
    return Array.isArray(value)
      ? value
          .filter(
            (id): id is string =>
              typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id),
          )
          .slice(-MAX_DECLINED_LIBRARIES)
      : [];
  } catch {
    return [];
  }
}

/** The stored backup folder, or null (the default) when absent or invalid. */
export function parseBackupFolder(
  json: string | null,
  field: keyof MainPrefs = "backupFolder",
): string | null {
  try {
    const raw: unknown = json === null ? null : JSON.parse(json);
    const value =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)[field]
        : null;
    return typeof value === "string" &&
      value.length > 0 &&
      value.length <= MAX_BACKUP_FOLDER_LENGTH &&
      !value.includes("\0")
      ? value
      : null;
  } catch {
    return null;
  }
}

/** The fields General's [Reset to defaults] resets (never the pane). */
export const GENERAL_FIELDS = ["appearance", "zoom"] as const;

const has = <T>(list: readonly T[], value: unknown): value is T =>
  list.includes(value as T);

/** Parses the stored JSON; anything unreadable reads its default. */
export function parsePrefs(json: string | null): DesktopPrefs {
  let raw: unknown = null;
  try {
    raw = json === null ? null : JSON.parse(json);
  } catch {
    raw = null;
  }
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    v: PREFS_SCHEMA_VERSION,
    appearance: has(APPEARANCES, record.appearance)
      ? record.appearance
      : DEFAULT_PREFS.appearance,
    zoom: has(ZOOM_LEVELS, record.zoom) ? record.zoom : DEFAULT_PREFS.zoom,
    settingsPane: has(SETTINGS_PANES, record.settingsPane)
      ? record.settingsPane
      : DEFAULT_PREFS.settingsPane,
  };
}

/**
 * The stored payload after a patch. A newer build's unknown fields are
 * kept (§5.2 "Versions": a downgraded app never drops them).
 */
export function mergePrefs(
  stored: string | null,
  patch: PrefsPatch | MainPrefs,
): string {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = stored === null ? null : JSON.parse(stored);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
      raw = parsed as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const version =
    typeof raw.v === "number" && raw.v > PREFS_SCHEMA_VERSION
      ? raw.v
      : PREFS_SCHEMA_VERSION;
  return JSON.stringify({ ...raw, ...patch, v: version });
}
