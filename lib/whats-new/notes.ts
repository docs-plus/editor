/**
 * Desktop release notes (test and release strategy §5.4; onboarding design
 * §1.5; brand design §4.4). One file per release in `desktop/whats-new/`,
 * written by `scripts/desktop-release-notes.ts` and edited by the owner in
 * the release-prep PR. The app bundles them as Help › What's New, and the
 * web `/releases` page (B6) will render the same files with this parser.
 *
 * The format is deliberately tiny, so no Markdown library is needed:
 *
 *   # TinyDocy 1.2.0
 *
 *   Released 2026-12-08 · Beta
 *
 *   - **Find and replace** works across the whole document.
 *   - Read [the guide](https://tiny.docs.plus/help) for more.
 *
 *   Library format 2 · Document schema 3 · Client schema 2
 *
 * Inline text knows only `**bold**` and `[text](https://…)` links; any other
 * link stays plain text. Pure: no DOM, no Node.
 */

export const MAX_BULLETS = 6;

export type Channel = "Beta" | "Stable";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string };

export type ReleaseNotes = {
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  channel: Channel;
  bullets: Inline[][];
  /** "Library format 2 · Document schema 3 · Client schema 2". */
  formats: string;
};

export type ParseResult =
  | { ok: true; notes: ReleaseNotes }
  | { ok: false; problems: string[] };

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const TITLE = /^# TinyDocy (\S+)$/;
const RELEASED = /^Released (\d{4}-\d{2}-\d{2}) · (Beta|Stable)$/;
const FORMATS = /^Library format \S+( · .+)?$/;
const INLINE = /\*\*([^*]+)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g;

export function isReleaseVersion(version: string): boolean {
  return VERSION.test(version);
}

/** A version's default channel: a prerelease suffix means Beta. */
export function channelOf(version: string): Channel {
  return version.includes("-") ? "Beta" : "Stable";
}

/** Splits a line into text, bold and `https:` link runs. */
export function parseInline(line: string): Inline[] {
  const runs: Inline[] = [];
  let last = 0;
  for (const match of line.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) runs.push({ kind: "text", text: line.slice(last, at) });
    if (match[1] !== undefined) runs.push({ kind: "strong", text: match[1] });
    else
      runs.push({ kind: "link", text: match[2] ?? "", href: match[3] ?? "" });
    last = at + match[0].length;
  }
  if (last < line.length) runs.push({ kind: "text", text: line.slice(last) });
  return runs;
}

function validDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date
  );
}

/** Parses one notes file; `problems` name the line for the owner. */
export function parseReleaseNotes(source: string): ParseResult {
  const problems: string[] = [];
  let titled = false;
  let version: string | null = null;
  let date: string | null = null;
  let channel: Channel | null = null;
  let formats: string | null = null;
  const bullets: string[] = [];

  source.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trimEnd();
    const at = `line ${index + 1}`;
    if (line.trim() === "") return;
    if (!titled) {
      titled = true;
      const title = TITLE.exec(line);
      if (title?.[1] && isReleaseVersion(title[1])) version = title[1];
      else problems.push(`${at}: expected "# TinyDocy <version>"`);
      return;
    }
    const released = RELEASED.exec(line);
    if (released) {
      if (date !== null) problems.push(`${at}: a second "Released" line`);
      else if (!validDate(released[1] ?? ""))
        problems.push(`${at}: not a real date`);
      date = released[1] ?? null;
      channel = (released[2] as Channel | undefined) ?? null;
      return;
    }
    if (line.startsWith("- ")) {
      if (formats !== null)
        problems.push(`${at}: bullets go before the format line`);
      bullets.push(line.slice(2).trim());
      return;
    }
    if (/^ {2,}\S/.test(line) && bullets.length > 0 && formats === null) {
      bullets[bullets.length - 1] += ` ${line.trim()}`;
      return;
    }
    if (FORMATS.test(line)) {
      if (formats !== null) problems.push(`${at}: a second format line`);
      formats = line;
      return;
    }
    problems.push(`${at}: not part of the notes format`);
  });

  if (version === null) problems.push('missing "# TinyDocy <version>"');
  if (date === null) problems.push('missing "Released YYYY-MM-DD · Beta"');
  if (formats === null)
    problems.push('missing "Library format N · Document schema N · …"');
  if (bullets.length === 0) problems.push("no bullets");
  if (bullets.length > MAX_BULLETS)
    problems.push(`${bullets.length} bullets; at most ${MAX_BULLETS}`);
  if (problems.length > 0 || !version || !date || !channel || !formats)
    return { ok: false, problems };
  return {
    ok: true,
    notes: {
      version,
      date,
      channel,
      formats,
      bullets: bullets.map(parseInline),
    },
  };
}

/** A security release: a bullet that starts with **Security:** (strategy §5.7). */
export function isSecurityRelease(release: ReleaseNotes): boolean {
  return release.bullets.some((runs) => {
    const first = runs[0];
    return first?.kind === "strong" && /^Security:?$/.test(first.text.trim());
  });
}

function compareIdentifiers(a: string, b: string): number {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);
  if (numeric.test(a)) return -1;
  if (numeric.test(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function splitPrerelease(version: string): [string, string | undefined] {
  const dash = version.indexOf("-");
  return dash < 0
    ? [version, undefined]
    : [version.slice(0, dash), version.slice(dash + 1)];
}

/** semver order: `1.2.0-beta.2` < `1.2.0-beta.10` < `1.2.0`. */
export function compareVersions(a: string, b: string): number {
  const [mainA, preA] = splitPrerelease(a);
  const [mainB, preB] = splitPrerelease(b);
  const partsA = mainA.split(".").map(Number);
  const partsB = mainB.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!preA || !preB) return preA ? -1 : preB ? 1 : 0;
  const idsA = preA.split(".");
  const idsB = preB.split(".");
  for (let i = 0; i < Math.max(idsA.length, idsB.length); i++) {
    if (idsA[i] === undefined) return -1;
    if (idsB[i] === undefined) return 1;
    const diff = compareIdentifiers(idsA[i] ?? "", idsB[i] ?? "");
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The anchor for a version's heading: `1.2.0-beta.1` → `1-2-0-beta-1`. */
export function versionAnchor(version: string): string {
  return version.replace(/[^0-9A-Za-z]+/g, "-");
}

/** "8 December 2026", the same on every machine (UTC). */
export function formatReleaseDate(date: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}
