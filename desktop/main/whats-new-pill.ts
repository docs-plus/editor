/**
 * When the What's New pill shows (onboarding design §1.5, OB3): at the first
 * launch whose version is a newer **minor or major** release than
 * `meta('last_seen_version')`. Never for a patch or a prerelease step of the
 * same minor, never for a downgrade (beta → stable) and never at the first
 * run, when there is nothing to compare with. Pure.
 *
 * Plan v7 ties the pill to the release manifest's `notes` flag; the update
 * feed (P3.3) carries none, so the minor-or-major rule here is that flag:
 * the release runbook writes notes for every such release.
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

export function whatsNewDecision(input: {
  current: string;
  lastSeen: string | null;
  firstRun: boolean;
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
  return newer
    ? { release: `${current.major}.${current.minor}`, markSeen: false }
    : { release: null, markSeen: true };
}
