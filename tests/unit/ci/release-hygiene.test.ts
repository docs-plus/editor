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

const BUNFIGS = [
  "bunfig.toml",
  "desktop/build/bunfig.toml",
  "desktop/smoke/bunfig.toml",
  "desktop/storage-harness/bunfig.toml",
];

const THREE_DAYS = 259_200;
const ADVISORY = /\b(GHSA(-[23456789cfghjmpqrvwx]{4}){3}|CVE-\d{4}-\d{4,})\b/;
const EXPIRES = /\bExpires (\d{4}-\d{2}-\d{2})\b/;

/** What is wrong with a bunfig's release-age settings (empty when fine). */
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
    if (!ADVISORY.test(note))
      problems.push("an exception must name its advisory (GHSA or CVE)");
    const expires = EXPIRES.exec(note)?.[1];
    if (!expires || Number.isNaN(Date.parse(expires)))
      problems.push("an exception must say `Expires YYYY-MM-DD`");
  });
  return problems;
}

describe("minimumReleaseAge", () => {
  test.each(BUNFIGS)("%s keeps the 3-day hold", (file) => {
    expect(releaseAgeProblems(read(file))).toEqual([]);
  });

  test("an exception with its advisory and expiry passes", () => {
    const toml = [
      "[install]",
      "minimumReleaseAge = 259200",
      "# Security override: GHSA-abcd-efgh-jmpq (Electron 45.3.3). Expires 2026-12-05;",
      "# remove it in a follow-up PR on or after that date.",
      'minimumReleaseAgeExcludes = ["electron"]',
    ].join("\n");
    // `abcd-efgh` holds letters GHSA ids never use: the id pattern is strict.
    expect(releaseAgeProblems(toml)).toEqual([
      "an exception must name its advisory (GHSA or CVE)",
    ]);
    expect(
      releaseAgeProblems(toml.replace("GHSA-abcd-efgh-jmpq", "CVE-2026-12345")),
    ).toEqual([]);
  });

  test("an exception without a note, or a lowered age, is refused", () => {
    expect(
      releaseAgeProblems(
        '[install]\nminimumReleaseAge = 259200\nminimumReleaseAgeExcludes = ["electron"]\n',
      ),
    ).toEqual([
      "an exception must name its advisory (GHSA or CVE)",
      "an exception must say `Expires YYYY-MM-DD`",
    ]);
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
