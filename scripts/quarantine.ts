/**
 * The flake quarantine's CI side (test strategy Q6, tests/TESTING.md).
 *
 *   bun scripts/quarantine.ts count
 *     prints `count=<n>` (for $GITHUB_OUTPUT): the job skips everything
 *     else when nothing is quarantined.
 *   bun scripts/quarantine.ts summary [<playwright-json-report>] [<today>]
 *     prints the Markdown job summary: each entry, its issue, its expiry
 *     (days left, or EXPIRED) and, with a report, how it did this run.
 *     Never fails: quarantined tests can't fail the gate.
 *
 * Dependency-free (runs before `bun install`).
 */
import { existsSync, readFileSync } from "node:fs";

import {
  MAX_DAYS,
  MAX_QUARANTINED,
  NEVER_QUARANTINE,
  QUARANTINE,
  QUARANTINE_TAG,
  type QuarantineEntry,
} from "../tests/quarantine";

const DAY_MS = 24 * 60 * 60 * 1000;

type ReportTest = { status?: string; results?: { status?: string }[] };
type ReportSpec = {
  title: string;
  file: string;
  tags?: string[];
  tests?: ReportTest[];
};
type ReportSuite = {
  title?: string;
  file?: string;
  specs?: ReportSpec[];
  suites?: ReportSuite[];
};

/** `file :: title` → the outcome of each quarantined spec in a JSON report. */
export function outcomes(report: {
  suites?: ReportSuite[];
}): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (suite: ReportSuite, titles: string[]) => {
    const here =
      suite.title && !suite.file?.endsWith(suite.title)
        ? [...titles, suite.title]
        : titles;
    for (const spec of suite.specs ?? []) {
      const results = (spec.tests ?? []).flatMap((test) => test.results ?? []);
      const statuses = results.map((result) => result.status ?? "unknown");
      const outcome =
        statuses.length === 0
          ? "not run"
          : statuses.every((status) => status === "passed")
            ? "passed"
            : statuses.includes("passed")
              ? "flaky"
              : (statuses.find((status) => status !== "passed") ?? "failed");
      for (const title of [spec.title, ...here])
        found.set(`${spec.file} :: ${title}`, outcome);
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return found;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE = /^(#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)$/;

const neverQuarantined = (spec: string) =>
  NEVER_QUARANTINE.paths.some((prefix) => spec.startsWith(prefix));

/** One test Playwright lists for `--grep @quarantine` (tag or title). */
export type TaggedTest = {
  /** The spec file, from the repository root. */
  spec: string;
  /** Its describe titles, outermost first, then its own title. */
  titles: string[];
};

const covers = (entry: QuarantineEntry, test: TaggedTest) =>
  entry.spec === test.spec && test.titles.includes(entry.title);

/**
 * What breaks the quarantine rules (tests/TESTING.md, "Flake policy"), or
 * nothing. `tagged` is every test Playwright selects for `@quarantine`
 * (by tag, by the constant or by its title), across every config;
 * `runsInQuarantine(spec)` says whether the `quarantine` project runs that
 * spec (one it can't run would run nowhere once quarantined).
 */
export function quarantineProblems(
  entries: readonly QuarantineEntry[],
  tagged: readonly TaggedTest[],
  runsInQuarantine: (spec: string) => boolean,
): string[] {
  const problems: string[] = [];
  if (tagged.length > MAX_QUARANTINED)
    problems.push(
      `${tagged.length} tests quarantined; at most ${MAX_QUARANTINED}.`,
    );
  for (const entry of entries) {
    const name = `${entry.spec} "${entry.title}"`;
    if (!DATE.test(entry.since) || !DATE.test(entry.until))
      problems.push(`${name}: since and until must be YYYY-MM-DD.`);
    else {
      const days = daysLeft(entry.until, entry.since);
      if (days < 0 || days > MAX_DAYS)
        problems.push(
          `${name}: quarantined for ${days} days; at most ${MAX_DAYS}.`,
        );
    }
    if (!ISSUE.test(entry.issue))
      problems.push(`${name}: issue must be #<n> or a GitHub issue URL.`);
    if (
      neverQuarantined(entry.spec) ||
      NEVER_QUARANTINE.title.test(entry.title)
    )
      problems.push(`${name}: on the never-quarantine list.`);
    if (!tagged.some((test) => covers(entry, test)))
      problems.push(
        `${name}: no test with this title is tagged ${QUARANTINE_TAG}.`,
      );
  }
  for (const test of tagged) {
    const name = `${test.spec} "${test.titles.join(" > ")}"`;
    if (
      neverQuarantined(test.spec) ||
      test.titles.some((title) => NEVER_QUARANTINE.title.test(title))
    )
      problems.push(
        `${name}: tagged ${QUARANTINE_TAG} but on the never-quarantine list.`,
      );
    else if (!runsInQuarantine(test.spec))
      problems.push(
        `${name}: tagged ${QUARANTINE_TAG}, but the quarantine project doesn't run this spec, so it would run nowhere. Fix it or mark it fixme instead.`,
      );
    else if (!entries.some((entry) => covers(entry, test)))
      problems.push(
        `${name}: tagged ${QUARANTINE_TAG} without an entry in tests/quarantine.ts.`,
      );
  }
  return problems;
}

/** Days from `today` until `until` (negative once expired). */
export function daysLeft(until: string, today: string): number {
  return Math.round((Date.parse(until) - Date.parse(today)) / DAY_MS);
}

export function summary(
  entries: readonly QuarantineEntry[],
  today: string,
  results?: Map<string, string>,
): string {
  const lines = [`## Quarantined tests (${entries.length})`, ""];
  if (entries.length === 0) {
    lines.push(`Nothing is tagged \`${QUARANTINE_TAG}\`.`);
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    'These run here only and can\'t fail the gate (tests/TESTING.md, "Flake policy").',
    "",
    "| Spec | Test | Issue | Since | Until | This run |",
    "|---|---|---|---|---|---|",
  );
  for (const entry of entries) {
    const left = daysLeft(entry.until, today);
    const until =
      left < 0 ? `${entry.until} **EXPIRED**` : `${entry.until} (${left} d)`;
    const spec = entry.spec.replace(/^tests\/e2e\//, "");
    const result =
      results?.get(`${spec} :: ${entry.title}`) ??
      (results ? "not found" : "not run");
    lines.push(
      `| ${entry.spec} | ${entry.title} | ${entry.issue} | ${entry.since} | ${until} | ${result} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function main(argv: string[]): void {
  const [command, reportPath, todayArg] = argv;
  if (command === "count") {
    console.log(`count=${QUARANTINE.length}`);
    return;
  }
  if (command === "summary") {
    const today = todayArg ?? new Date().toISOString().slice(0, 10);
    let results: Map<string, string> | undefined;
    if (reportPath && existsSync(reportPath)) {
      try {
        results = outcomes(JSON.parse(readFileSync(reportPath, "utf8")));
      } catch {
        results = undefined;
      }
    }
    process.stdout.write(summary(QUARANTINE, today, results));
    for (const entry of QUARANTINE)
      if (daysLeft(entry.until, today) < 0)
        console.log(
          `::warning::Quarantine expired: ${entry.spec} "${entry.title}" (${entry.issue}); fix or delete it.`,
        );
    return;
  }
  console.error(
    "usage: bun scripts/quarantine.ts count | summary [report.json] [YYYY-MM-DD]",
  );
  process.exitCode = 2;
}

if (import.meta.main) main(process.argv.slice(2));
