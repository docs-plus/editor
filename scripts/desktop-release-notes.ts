/**
 * Desktop release notes (test and release strategy §5.4; release runbook
 * step 2). Collects the `- **Desktop:** …` bullets added to CHANGELOG.md
 * since the last `desktop-v*` tag into `desktop/whats-new/<version>.md`,
 * which the owner then trims to at most 6 bullets in the release-prep PR.
 * The app bundles those files as Help › What's New (never fetched).
 *
 *   bun scripts/desktop-release-notes.ts --version 0.2.0-beta.1
 *       [--since <git ref>] [--date YYYY-MM-DD] [--force]
 *   bun scripts/desktop-release-notes.ts --check
 *
 * `--since` defaults to the newest `desktop-v*` tag (every Desktop bullet
 * when there is none). `--check` parses every notes file and exits 1 on a
 * problem; the unit tests run the same check.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { FORMAT_VERSION } from "../desktop/storage/engine/schema";
import { DOC_SCHEMA } from "../lib/doc-migrations";
import { CLIENT_SCHEMA } from "../lib/schema-version";
import {
  channelOf,
  isReleaseVersion,
  MAX_BULLETS,
  parseReleaseNotes,
} from "../lib/whats-new/notes";

const ROOT = resolve(import.meta.dir, "..");
export const NOTES_DIR = join(ROOT, "desktop/whats-new");
const DESKTOP_BULLET = /^- \*\*Desktop:\*\*\s+(.*)$/;

/** The text of every `- **Desktop:** …` bullet, wrapped lines joined. */
export function desktopLines(changelog: string): string[] {
  const lines: string[] = [];
  let open = false;
  for (const raw of changelog.split(/\r?\n/)) {
    const start = DESKTOP_BULLET.exec(raw.trimEnd());
    if (start) {
      lines.push((start[1] ?? "").trim());
      open = true;
    } else if (open && /^ {2,}\S/.test(raw)) {
      lines[lines.length - 1] += ` ${raw.trim()}`;
    } else open = false;
  }
  return lines;
}

/** The Desktop bullets in `current` that `previous` didn't have. */
export function newDesktopLines(current: string, previous: string): string[] {
  const seen = new Set(desktopLines(previous));
  return desktopLines(current).filter((line) => !seen.has(line));
}

export function formatsLine(): string {
  return `Library format ${FORMAT_VERSION} · Document schema ${DOC_SCHEMA} · Client schema ${CLIENT_SCHEMA}`;
}

export function renderNotes(input: {
  version: string;
  date: string;
  lines: string[];
  formats: string;
}): string {
  return [
    `# TinyDocy ${input.version}`,
    "",
    `Released ${input.date} · ${channelOf(input.version)}`,
    "",
    ...input.lines.map((line) => `- ${line}`),
    "",
    input.formats,
    "",
  ].join("\n");
}

/** Every notes file's problems, by file name (empty when all parse). */
export function checkNotesDir(dir = NOTES_DIR): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (!existsSync(dir)) return problems;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const result = parseReleaseNotes(readFileSync(join(dir, file), "utf8"));
    const expected = `${result.ok ? result.notes.version : ""}.md`;
    const list = result.ok ? [] : result.problems;
    if (result.ok && file !== expected)
      list.push(`the file must be named ${expected}`);
    if (list.length > 0) problems[file] = list;
  }
  return problems;
}

function git(args: string[]): string | null {
  const run = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  return run.success ? run.stdout.toString() : null;
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function main(args: string[]): number {
  if (args.includes("--check")) {
    const problems = checkNotesDir();
    for (const [file, list] of Object.entries(problems))
      for (const problem of list) console.error(`${file}: ${problem}`);
    return Object.keys(problems).length > 0 ? 1 : 0;
  }

  const version = flag(args, "--version");
  if (!version || !isReleaseVersion(version)) {
    console.error("Usage: --version X.Y.Z[-beta.N] (see the file header)");
    return 2;
  }
  const date = flag(args, "--date") ?? new Date().toISOString().slice(0, 10);
  const target = join(NOTES_DIR, `${version}.md`);
  if (existsSync(target) && !args.includes("--force")) {
    console.error(`${target} exists; pass --force to rewrite it.`);
    return 1;
  }

  const since =
    flag(args, "--since") ??
    git(["describe", "--tags", "--abbrev=0", "--match", "desktop-v*"])?.trim();
  const previous = since ? git(["show", `${since}:CHANGELOG.md`]) : "";
  if (previous === null) {
    console.error(`Can't read CHANGELOG.md at ${since}.`);
    return 1;
  }
  const lines = newDesktopLines(
    readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"),
    previous,
  );
  if (lines.length === 0) {
    console.error(
      `No "Desktop:" bullets since ${since || "the start"}; write ${target} by hand.`,
    );
    return 1;
  }

  writeFileSync(
    target,
    renderNotes({ version, date, lines, formats: formatsLine() }),
  );
  console.log(`Wrote ${target} (${lines.length} bullets).`);
  if (lines.length > MAX_BULLETS)
    console.log(
      `Trim it to ${MAX_BULLETS} bullets in user voice before merging; the unit tests refuse more.`,
    );
  console.log(
    `Add under "## [Unreleased]" in CHANGELOG.md:\n\n## Desktop ${version}\n\nRelease notes: [desktop/whats-new/${version}.md](desktop/whats-new/${version}.md).\n`,
  );
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
