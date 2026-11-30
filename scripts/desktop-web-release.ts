/**
 * Writes `lib/desktop-release.json`, the download page's record of the
 * current desktop release (brand spec §4.2, B3), from a release folder.
 *
 *   gh run download <run> -n tinydocy-desktop-1.0.0-beta.1 -D "$TMPDIR/rel"
 *   bun scripts/desktop-web-release.ts --dir "$TMPDIR/rel/release" \
 *     --version 1.0.0-beta.1 --base-url https://<feed host>/desktop/beta/
 *
 * - Reads the folder's `SHA256SUMS` (release-desktop.yml writes it) and
 *   checks every installer it lists against the bytes in the folder, so the
 *   page can never publish a checksum for a file that isn't the one shipped.
 * - Lists only the installers people download (DMG, NSIS, deb, AppImage),
 *   with their sizes; update payloads, block maps and `latest*.yml` stay out.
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
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  notesUrlOf,
  parseSha256Sums,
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

export interface Options {
  dir: string;
  version: string;
  baseUrl: string;
  channel?: DesktopChannel;
  date: string;
  notesUrl?: string;
  /** undefined keeps the current note; null clears it. */
  notice?: string | null;
  previous?: DesktopRelease;
}

export function checkBaseUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("--base-url must be https");
  if (url.search || url.hash || url.username || url.password)
    throw new Error("--base-url may not carry a query, hash or credentials");
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

/**
 * Whether an installer name carries exactly `version`, between the `-` or
 * `_` separators electron-builder puts around it (so `beta.10` is not
 * `beta.1`).
 */
export const carriesVersion = (name: string, version: string) =>
  name.includes(`-${version}-`) ||
  name.includes(`_${version}_`) ||
  name.includes(`-${version}.`) ||
  name.includes(`_${version}.`);

export function buildRelease(options: Options): DesktopRelease {
  if (!DESKTOP_VERSION.test(options.version))
    throw new Error(`not a desktop version: ${options.version}`);
  const channel = options.channel ?? channelOf(options.version);
  if (options.version.includes("-internal."))
    throw new Error(`${options.version} is an internal build, not on the feed`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.date))
    throw new Error(`--date must be YYYY-MM-DD: ${options.date}`);
  const baseUrl = checkBaseUrl(options.baseUrl);

  const sumsPath = path.join(options.dir, "SHA256SUMS");
  if (!existsSync(sumsPath)) throw new Error(`no SHA256SUMS in ${options.dir}`);
  const sums = parseSha256Sums(readFileSync(sumsPath, "utf8"));

  const files: DesktopReleaseFile[] = [];
  for (const [name, sha256] of sums) {
    const kind = classifyFile(name);
    if (!kind) continue;
    if (!carriesVersion(name, options.version))
      throw new Error(`${name} is not version ${options.version}`);
    const file = path.join(options.dir, name);
    if (!existsSync(file)) throw new Error(`listed but missing: ${name}`);
    const actual = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
    if (actual !== sha256) throw new Error(`checksum mismatch: ${name}`);
    files.push({
      ...kind,
      name,
      bytes: statSync(file).size,
      sha256,
      url: new URL(encodeURIComponent(name), baseUrl).href,
    });
  }
  if (files.length === 0) throw new Error("SHA256SUMS lists no installer");
  const seen = new Set<string>();
  for (const file of files) {
    const key = `${file.os}/${file.arch}/${file.format}`;
    if (seen.has(key)) throw new Error(`two installers for ${key}`);
    seen.add(key);
  }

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
      out: { type: "string", default: DEFAULT_OUT },
    },
  });
  if (!values.dir || !values.version || !values["base-url"]) {
    console.error(
      "usage: bun scripts/desktop-web-release.ts --dir <release folder> --version <x.y.z[-beta.n]> --base-url https://<feed>/desktop/<channel>/ [--channel stable|beta] [--date YYYY-MM-DD] [--notes-url /releases#…] [--notice <text>] [--out lib/desktop-release.json]",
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
  const previous = existsSync(out)
    ? (JSON.parse(readFileSync(out, "utf8")) as DesktopRelease)
    : undefined;
  try {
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
