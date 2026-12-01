/**
 * Writes `lib/desktop-release.json`, the download page's record of the
 * current desktop release (brand spec §4.2, B3), from a release folder.
 *
 * Download the release artifact of the **tag run**, never a dry run
 * (`event` must be `push` and `headBranch` the `desktop-v<version>` tag):
 *
 *   gh run view <run> --json event,headBranch,conclusion
 *   gh run download <run> -n tinydocy-desktop-1.0.0-beta.1 -D "$TMPDIR/rel"
 *   bun scripts/desktop-web-release.ts --dir "$TMPDIR/rel/release" \
 *     --version 1.0.0-beta.1 --base-url https://<feed host>/desktop/beta/
 *
 * A dry run's files are named `0.0.0-dryrun.<run>`, a version this script
 * refuses, and their names never match a real `--version`.
 *
 * - Reads the folder's `SHA256SUMS` (release-desktop.yml writes it) and
 *   checks every installer it lists against the bytes in the folder, so the
 *   page can never publish a checksum for a file that isn't the one shipped.
 * - Lists only the installers people download (DMG, NSIS, deb, AppImage),
 *   with their sizes; update payloads, block maps and `latest*.yml` stay out.
 *   Each name must be exactly `--version`'s electron-builder name, and all
 *   five installers must be there unless `--allow-partial` is passed.
 * - Reads plain files only (no symbolic links) and refuses CRLF sums.
 * - Keeps `notice` and `requirements` from the current JSON (they are edited
 *   by hand: halt step 2, the testers' systems). `--notice` sets or clears
 *   (`--notice ""`) the halt note.
 * - The channel follows the version (a `-beta.N` build is Beta) unless
 *   `--channel` says otherwise; internal builds are refused.
 *
 * Runs locally or in a job with no secrets; it only reads files and writes
 * one JSON file. The page flips when the version reaches 100 % on its
 * channel (test strategy §5.5), so the PR that commits this output is made
 * then, not at tag time.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  channelOf,
  classifyFile,
  compareFiles,
  DESKTOP_VERSION,
  type DesktopChannel,
  type DesktopRelease,
  type DesktopReleaseFile,
  isInstallerOf,
  kindKey,
  notesUrlOf,
  parseSha256Sums,
  REQUIRED_INSTALLERS,
} from "@/lib/desktop-release";

export const DEFAULT_OUT = "lib/desktop-release.json";

/**
 * Until a release records tested systems: macOS 13 follows Electron 44+
 * (brand spec §4.3), Windows is x64 only, and Linux lists only the
 * distributions testers have run (D32), so none yet.
 */
export const DEFAULT_REQUIREMENTS: DesktopRelease["requirements"] = {
  macos: "13",
  windows: "10 (64-bit)",
  linuxTested: [],
};

/** What a new record keeps from the current one: the hand-edited fields. */
export type Previous = Pick<
  DesktopRelease,
  "notice" | "requirements" | "signing"
>;

const isNameOrNull = (value: unknown) =>
  value === null || (typeof value === "string" && value.trim() !== "");

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The current `lib/desktop-release.json`'s hand-edited fields, checked. */
export function parsePrevious(text: string): Previous {
  const record = JSON.parse(text) as Partial<Record<keyof Previous, unknown>>;
  const { notice, requirements, signing } = record ?? {};
  const sign = signing as
    | Partial<Record<"mac" | "windows", unknown>>
    | undefined;
  if (
    signing !== undefined &&
    (!isNameOrNull(sign?.mac) || !isNameOrNull(sign?.windows))
  )
    throw new Error("the current record's signing is malformed");
  if (notice !== null && typeof notice !== "string")
    throw new Error("the current record's notice is not text or null");
  const r = requirements as Partial<Previous["requirements"]> | undefined;
  if (
    typeof r?.macos !== "string" ||
    typeof r.windows !== "string" ||
    !isStringArray(r.linuxTested)
  )
    throw new Error("the current record's requirements are malformed");
  return {
    notice,
    requirements: {
      macos: r.macos,
      windows: r.windows,
      linuxTested: r.linuxTested,
    },
    ...(signing === undefined
      ? {}
      : {
          signing: {
            mac: (sign?.mac as string | null) ?? null,
            windows: (sign?.windows as string | null) ?? null,
          },
        }),
  };
}

/** A real calendar day as `YYYY-MM-DD` (no 2027-13-45). */
export function isCalendarDate(text: string): boolean {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export interface Options {
  dir: string;
  version: string;
  baseUrl: string;
  channel?: DesktopChannel;
  date: string;
  notesUrl?: string;
  /** undefined keeps the current note; null clears it. */
  notice?: string | null;
  previous?: Previous;
  /** Accept a record without all five installers (default false). */
  allowPartial?: boolean;
}

export function checkBaseUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("--base-url must be https");
  if (url.search || url.hash || url.username || url.password)
    throw new Error("--base-url may not carry a query, hash or credentials");
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

export function buildRelease(options: Options): DesktopRelease {
  if (options.version.includes("-dryrun."))
    throw new Error(`${options.version} is a dry run, not a release`);
  if (!DESKTOP_VERSION.test(options.version))
    throw new Error(`not a desktop version: ${options.version}`);
  const channel = options.channel ?? channelOf(options.version);
  if (options.version.includes("-internal."))
    throw new Error(`${options.version} is an internal build, not on the feed`);
  if (!isCalendarDate(options.date))
    throw new Error(`--date must be a real YYYY-MM-DD day: ${options.date}`);
  const baseUrl = checkBaseUrl(options.baseUrl);

  const sumsPath = path.join(options.dir, "SHA256SUMS");
  if (!existsSync(sumsPath)) throw new Error(`no SHA256SUMS in ${options.dir}`);
  const sums = parseSha256Sums(readFileSync(sumsPath, "utf8"));

  const files: DesktopReleaseFile[] = [];
  for (const [name, sha256] of sums) {
    const kind = classifyFile(name);
    if (!kind) continue;
    if (!isInstallerOf(name, options.version))
      throw new Error(`${name} is not version ${options.version}`);
    const file = path.join(options.dir, name);
    const stat = existsSync(file) ? lstatSync(file) : undefined;
    if (!stat) throw new Error(`listed but missing: ${name}`);
    if (!stat.isFile()) throw new Error(`not a plain file: ${name}`);
    const bytes = readFileSync(file);
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== sha256) throw new Error(`checksum mismatch: ${name}`);
    files.push({
      ...kind,
      name,
      bytes: bytes.length,
      sha256,
      url: new URL(encodeURIComponent(name), baseUrl).href,
    });
  }
  if (files.length === 0) throw new Error("SHA256SUMS lists no installer");
  const seen = new Set<string>();
  for (const file of files) {
    const key = kindKey(file);
    if (seen.has(key)) throw new Error(`two installers for ${key}`);
    seen.add(key);
  }
  const missing = REQUIRED_INSTALLERS.map(kindKey).filter(
    (key) => !seen.has(key),
  );
  if (missing.length > 0 && !options.allowPartial)
    throw new Error(
      `missing installers: ${missing.join(", ")} (--allow-partial to publish without them)`,
    );

  return {
    version: options.version,
    channel,
    date: options.date,
    notesUrl: options.notesUrl ?? notesUrlOf(options.version),
    notice:
      options.notice === undefined
        ? (options.previous?.notice ?? null)
        : options.notice,
    requirements: options.previous?.requirements ?? DEFAULT_REQUIREMENTS,
    files: files.sort(compareFiles),
    // Unsigned until the owner records who signs (OB4).
    signing: options.previous?.signing ?? { mac: null, windows: null },
  };
}

function main(): number {
  const { values } = parseArgs({
    options: {
      dir: { type: "string" },
      version: { type: "string" },
      "base-url": { type: "string" },
      channel: { type: "string" },
      date: { type: "string" },
      "notes-url": { type: "string" },
      notice: { type: "string" },
      "allow-partial": { type: "boolean", default: false },
      out: { type: "string", default: DEFAULT_OUT },
    },
  });
  if (!values.dir || !values.version || !values["base-url"]) {
    console.error(
      "usage: bun scripts/desktop-web-release.ts --dir <release folder> --version <x.y.z[-beta.n]> --base-url https://<feed>/desktop/<channel>/ [--channel stable|beta] [--date YYYY-MM-DD] [--notes-url /releases#…] [--notice <text>] [--allow-partial] [--out lib/desktop-release.json]",
    );
    return 2;
  }
  if (
    values.channel !== undefined &&
    values.channel !== "stable" &&
    values.channel !== "beta"
  ) {
    console.error("--channel takes stable or beta");
    return 2;
  }
  const out = values.out as string;
  try {
    const previous = existsSync(out)
      ? parsePrevious(readFileSync(out, "utf8"))
      : undefined;
    const release = buildRelease({
      dir: values.dir,
      version: values.version,
      baseUrl: values["base-url"],
      channel: values.channel as DesktopChannel | undefined,
      date: values.date ?? new Date().toISOString().slice(0, 10),
      notesUrl: values["notes-url"],
      notice:
        values.notice === undefined ? undefined : values.notice.trim() || null,
      previous,
      allowPartial: values["allow-partial"],
    });
    writeFileSync(out, `${JSON.stringify(release, null, 2)}\n`);
    console.log(
      `[desktop-web-release] ${release.version} (${release.channel}), ${release.files.length} files → ${out}`,
    );
    return 0;
  } catch (error) {
    console.error(`[desktop-web-release] ${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main());
