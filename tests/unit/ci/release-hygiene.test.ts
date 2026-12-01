/**
 * Desktop release hygiene (plan P3.4; test and release strategy §4.4, §4.5,
 * §5.7; docs/operations/desktop-release-runbook.md):
 * - every `bunfig.toml` keeps the 3-day `minimumReleaseAge`, and a
 *   per-package exception (the documented override for an Electron
 *   security release) names its advisory and expiry directly above it;
 * - the `desktop-bug` form keeps the field ids Report a Problem links to
 *   and its "Don't paste document text" reminders;
 * - the `desktop-release` checklist keeps the strategy's release gates.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { parse } from "yaml";

const ROOT = resolve(import.meta.dir, "../../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** Every `bunfig.toml` in the repository (the root and each desktop package). */
const BUNFIGS = [
  ...new Bun.Glob("**/bunfig.toml").scanSync({ cwd: ROOT, dot: false }),
]
  .filter((file) => !file.split(/[\\/]/).includes("node_modules"))
  .sort();

const THREE_DAYS = 259_200;
const ADVISORY = /\b(GHSA(-[23456789cfghjmpqrvwx]{4}){3}|CVE-\d{4}-\d{4,})\b/;
/** Placeholders that look like ids: `x` is a valid GHSA character. */
const PLACEHOLDER = /\bGHSA(-x{4}){3}\b|\bCVE-0{4}-0+\b/i;
const EXPIRES = /\bExpires (\d{4}-\d{2}-\d{2})\b/;

/**
 * What is wrong with a bunfig's release-age settings (empty when fine).
 *
 * An `Expires` date in the past is deliberately not a failure: CI would
 * then turn red on `main` for every unrelated PR the day it passes. The
 * removal is a row in the release issue (desktop release runbook).
 */
function releaseAgeProblems(toml: string): string[] {
  const problems: string[] = [];
  const age = /^minimumReleaseAge\s*=\s*(\d+)\s*$/m.exec(toml);
  if (!age || Number(age[1]) < THREE_DAYS)
    problems.push("minimumReleaseAge must stay at 259200 or more");
  const lines = toml.split("\n");
  lines.forEach((line, index) => {
    if (!/^\s*minimumReleaseAgeExcludes\s*=/.test(line)) return;
    const comments: string[] = [];
    for (let i = index - 1; i >= 0 && /^\s*#/.test(lines[i] ?? ""); i--)
      comments.unshift(lines[i] ?? "");
    const note = comments.join(" ");
    if (!ADVISORY.test(note) || PLACEHOLDER.test(note))
      problems.push("an exception must name its advisory (GHSA or CVE)");
    const expires = EXPIRES.exec(note)?.[1];
    if (!expires || Number.isNaN(Date.parse(expires)))
      problems.push("an exception must say `Expires YYYY-MM-DD`");
  });
  return problems;
}

/** An exception block as the runbook shows it, with `advisory` in it. */
const exception = (advisory: string) =>
  [
    "[install]",
    "minimumReleaseAge = 259200",
    `# Security override: ${advisory} (Electron 45.3.3). Expires 2026-12-05;`,
    "# remove it in a follow-up PR on or after that date.",
    'minimumReleaseAgeExcludes = ["electron"]',
  ].join("\n");

const NO_ADVISORY = "an exception must name its advisory (GHSA or CVE)";

describe("minimumReleaseAge", () => {
  test("finds every bunfig, outside node_modules", () => {
    expect(BUNFIGS).toEqual(
      expect.arrayContaining([
        "bunfig.toml",
        "desktop/build/bunfig.toml",
        "desktop/smoke/bunfig.toml",
        "desktop/storage-harness/bunfig.toml",
      ]),
    );
  });

  test.each(BUNFIGS)("%s keeps the 3-day hold", (file) => {
    expect(releaseAgeProblems(read(file))).toEqual([]);
  });

  test("an exception naming a real GHSA or CVE id and an expiry passes", () => {
    expect(releaseAgeProblems(exception("GHSA-2c3f-gh4j-m5pq"))).toEqual([]);
    expect(releaseAgeProblems(exception("CVE-2026-12345"))).toEqual([]);
  });

  test("an id with characters GHSA never uses is refused", () => {
    expect(releaseAgeProblems(exception("GHSA-abcd-efgh-jmpq"))).toEqual([
      NO_ADVISORY,
    ]);
  });

  test("placeholders are refused, including the runbook's example", () => {
    for (const placeholder of [
      "GHSA-<id>",
      "GHSA-xxxx-xxxx-xxxx",
      "CVE-0000-0000",
    ])
      expect(releaseAgeProblems(exception(placeholder))).toEqual([NO_ADVISORY]);
    const runbook = read("docs/operations/desktop-release-runbook.md");
    const example = /```toml\n([\s\S]*?)```/.exec(runbook)?.[1] ?? "";
    const toml = example.replace(/^ {3}/gm, "");
    expect(toml).toContain("minimumReleaseAgeExcludes");
    expect(releaseAgeProblems(toml)).toEqual([NO_ADVISORY]);
  });

  test("an exception without a note, or a lowered age, is refused", () => {
    expect(
      releaseAgeProblems(
        '[install]\nminimumReleaseAge = 259200\nminimumReleaseAgeExcludes = ["electron"]\n',
      ),
    ).toEqual([NO_ADVISORY, "an exception must say `Expires YYYY-MM-DD`"]);
    expect(releaseAgeProblems("[install]\nminimumReleaseAge = 3600\n")).toEqual(
      ["minimumReleaseAge must stay at 259200 or more"],
    );
  });
});

type FormField = {
  type: string;
  id?: string;
  attributes: { label?: string; description?: string; value?: string };
};

describe("issue templates", () => {
  test("the desktop-bug form keeps the ids Report a Problem links to", () => {
    const form = parse(read(".github/ISSUE_TEMPLATE/desktop-bug.yml")) as {
      labels: string[];
      body: FormField[];
    };
    const ids = form.body.map((field) => field.id).filter(Boolean);
    expect(ids).toEqual(
      expect.arrayContaining(["version", "os", "document", "diagnostics"]),
    );
    expect(form.labels).toContain("desktop");
    const diagnostics = form.body.find((field) => field.id === "diagnostics");
    expect(diagnostics?.type).toBe("textarea");
    expect(diagnostics?.attributes.description).toContain(
      "Don't paste document text",
    );
    const intro = form.body.find((field) => field.type === "markdown");
    expect(intro?.attributes.value).toContain("Don't paste document text");
  });

  test("the desktop-release checklist keeps the release gates", () => {
    const checklist = read(".github/ISSUE_TEMPLATE/desktop-release.md");
    expect(checklist).toContain('labels: ["desktop-release"]');
    for (const gate of [
      "No open S0 or S1",
      "provenance, SBOM, signature and notarization",
      "N-1 → N update",
      "Gatekeeper shows no block",
      "halt has been rehearsed",
      "What's New",
      "never for a `format_version` change",
    ])
      expect(checklist).toContain(gate);
  });

  test("SECURITY.md links the runbook's security-release section", () => {
    const policy = read("SECURITY.md");
    expect(policy).toContain(
      "docs/operations/desktop-release-runbook.md#security-releases-within-7-days",
    );
    expect(read("docs/operations/desktop-release-runbook.md")).toContain(
      "## Security releases within 7 days",
    );
    expect(existsSync(join(ROOT, ".github/ISSUE_TEMPLATE/config.yml"))).toBe(
      true,
    );
  });
});
