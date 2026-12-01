/**
 * The desktop update feed's shared shapes (P3.3; plan §7 "Updates", test
 * strategy §4.1 and §5.5, UX §5.7, preferences rows 22–23).
 *
 * - **Channels.** `stable` reads `latest*.yml`, `beta` reads `beta*.yml`.
 *   The default is computed from the running version and never stored: a
 *   prerelease (`1.2.0-beta.3`) is Beta, a plain version Stable. Only a
 *   choice the person makes is stored, and it wins.
 * - **Status.** Main owns the updater; the Settings window and the menu
 *   read {@link UpdateStatus} and never see a URL or a path.
 *
 * No runtime imports (desktop/shared rule, architecture §3.3).
 */

export const UPDATE_CHANNELS = ["stable", "beta"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** Does this version carry a prerelease suffix (`-beta.N`, `-rc.1`)? */
export function isPrereleaseVersion(version: string): boolean {
  // SemVer: the prerelease part follows the first "-" after the patch
  // number, before any "+build" part.
  const core = version.split("+", 1)[0] ?? "";
  return /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(core);
}

/** The computed default (preferences row 23): never stored. */
export function defaultChannel(version: string): UpdateChannel {
  return isPrereleaseVersion(version) ? "beta" : "stable";
}

/**
 * How this install updates:
 * - `in-app`: download, then install on quit or Restart Now.
 * - `manual`: check only, and send the person to the download page (a
 *   `.deb`, a Linux build without the manifest key, or any Linux build
 *   that isn't an AppImage).
 * - `off`: never contacts the feed (dev runs, tests without a test feed,
 *   a build without a feed URL).
 */
export const UPDATE_MODES = ["in-app", "manual", "off"] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];

export const UPDATE_PHASES = [
  "idle",
  "checking",
  "up-to-date",
  "available",
  "downloading",
  "downloaded",
  "error",
] as const;
export type UpdatePhase = (typeof UPDATE_PHASES)[number];

/**
 * Running an x64 build under translation: Rosetta on an Apple silicon Mac,
 * or x64 emulation on Windows on Arm.
 */
export const UPDATE_REFUSALS = ["clock", "manifest"] as const;
export type UpdateRefusal = (typeof UPDATE_REFUSALS)[number];

/** The refusal kind the Settings pane explains (`clock` gets the clock hint). */
export function refusalKind(reason: string): UpdateRefusal {
  return reason === "expired" ||
    reason === "from_the_future" ||
    reason === "before_build"
    ? "clock"
    : "manifest";
}

export type ArchNote = "rosetta" | "windows-arm" | null;

export type UpdateStatus = {
  mode: UpdateMode;
  phase: UpdatePhase;
  /** The running version. */
  version: string;
  /** The version the feed offers, once a check found one. */
  available: string | null;
  /** Download progress, a whole 0–100, while downloading. */
  percent: number | null;
  /** When the last check finished (ms since the epoch), or null. */
  checkedAt: number | null;
  /** The channel in effect, and whether the person chose it. */
  channel: UpdateChannel;
  channelChosen: boolean;
  /** What failed last: a check, or a download. */
  failed: "check" | "download" | null;
  /**
   * Why the last check's manifest was refused: `clock` (expired, issued in
   * the future or before this build: a wrong clock, or a feed not re-signed
   * in time) or `manifest` (any other refusal). Null otherwise.
   */
  refusal: UpdateRefusal | null;
  archNote: ArchNote;
};
