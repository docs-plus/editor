/**
 * When the What's New pill shows (onboarding design §1.5, OB3): at the first
 * launch whose version is a newer **minor or major** release than
 * `meta('last_seen_version')`. Never for a patch or a prerelease step of the
 * same minor, never for a downgrade (beta → stable) and never at the first
 * run, when there is nothing to compare with. Pure.
 *
 * Plan v7 ties the pill to the release manifest's `notes` flag; the update
 * feed (P3.3) carries none, so the pill needs both a minor-or-major step
 * and notes bundled for this exact version (`desktop/whats-new/<v>.md`,
 * listed by the build): a prerelease of a minor without notes shows
 * nothing, and is recorded as seen.
 */

type Parsed = { major: number; minor: number; patch: number; pre: string };

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export const MAX_VERSION_LENGTH = 64;

export function parseVersion(version: string): Parsed | null {
  if (version.length > MAX_VERSION_LENGTH) return null;
  const match = VERSION.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? "",
  };
}

/** Semver order; a prerelease sorts before its release. */
export function compareParsed(a: Parsed, b: Parsed): number {
  for (const key of ["major", "minor", "patch"] as const)
    if (a[key] !== b[key]) return a[key] - b[key];
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  const left = a.pre.split(".");
  const right = b.pre.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null && nx !== ny) return nx - ny;
    if (nx === null || ny === null) {
      if (nx !== null) return -1;
      if (ny !== null) return 1;
      if (x !== y) return x < y ? -1 : 1;
    }
  }
  return 0;
}

export type WhatsNewDecision = {
  /** The release the pill names ("1.4"), or null for no pill. */
  release: string | null;
  /** Record this version as seen now (no pill is coming for it). */
  markSeen: boolean;
};

/** `1.4.0.md` → `1.4.0`, for the files of `desktop/whats-new/`. */
export function notesVersionsIn(files: readonly string[]): string[] {
  return files
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .map((file) => file.slice(0, -".md".length))
    .filter((version) => parseVersion(version) !== null);
}

/**
 * The versions this build bundles notes for (the build defines
 * `TINYDOCY_NOTES_VERSIONS`). Unbundled (unit tests, dev), none.
 */
export function bundledNotesVersions(): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(
      process.env.TINYDOCY_NOTES_VERSIONS ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

export function whatsNewDecision(input: {
  current: string;
  lastSeen: string | null;
  firstRun: boolean;
  /** Versions with bundled notes: no notes, no pill (nothing to open). */
  notes: readonly string[];
}): WhatsNewDecision {
  const current = parseVersion(input.current);
  if (!current) return { release: null, markSeen: false };
  const last = input.lastSeen ? parseVersion(input.lastSeen) : null;
  // First run, or a library from before OB3: start counting from here.
  if (input.firstRun || !last) return { release: null, markSeen: true };
  const order = compareParsed(current, last);
  // A downgrade keeps the newer version as seen, so going back up to it
  // shows nothing either.
  if (order <= 0) return { release: null, markSeen: false };
  const newer = current.major !== last.major || current.minor !== last.minor;
  if (!newer || !input.notes.includes(input.current))
    return { release: null, markSeen: true };
  return { release: `${current.major}.${current.minor}`, markSeen: false };
}
