/**
 * Q6: the flake quarantine. The registry and the tags agree, the limits
 * hold (5 tests, 14 days), nothing on the never-quarantine list is
 * quarantined, every gating Playwright project skips the tag, and the CI
 * summary shows each entry with its expiry.
 */
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import config from "@/playwright.config";
import electronConfig from "@/playwright.electron.config";
import {
  daysLeft,
  outcomes,
  quarantineProblems,
  summary,
} from "@/scripts/quarantine";
import {
  QUARANTINE,
  QUARANTINE_TAG,
  type QuarantineEntry,
} from "@/tests/quarantine";

const ROOT = process.cwd();
const read = (file: string) => {
  const full = path.join(ROOT, file);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
};

/** Spec files (and load scripts) that carry the tag as a string. */
function taggedFiles(): string[] {
  const glob = new Bun.Glob("tests/{e2e,electron,load}/**/*.ts");
  const literal = new RegExp(`["'\`]${QUARANTINE_TAG}["'\`]`);
  return [...glob.scanSync(ROOT)].filter((file) =>
    literal.test(readFileSync(path.join(ROOT, file), "utf8")),
  );
}

const entry = (overrides: Partial<QuarantineEntry> = {}): QuarantineEntry => ({
  spec: "tests/e2e/toolbar.spec.ts",
  title: "toolbar",
  issue: "#1",
  since: "2026-12-01",
  until: "2026-12-10",
  ...overrides,
});

describe("the quarantine registry", () => {
  it("agrees with the tags and keeps every rule", () => {
    expect(quarantineProblems(QUARANTINE, read, taggedFiles())).toEqual([]);
  });

  it("refuses more than 5 tests, more than 14 days, a bad issue and an untagged entry", () => {
    const spec = `test("toolbar", { tag: "${QUARANTINE_TAG}" }, () => {});`;
    const source = (file: string) =>
      file === "tests/e2e/toolbar.spec.ts" ? spec : "test('x')";
    expect(
      quarantineProblems(
        Array.from({ length: 6 }, () => entry()),
        source,
        ["tests/e2e/toolbar.spec.ts"],
      ),
    ).toContain("6 tests quarantined; at most 5.");
    expect(
      quarantineProblems([entry({ until: "2026-12-16" })], source, []).join(),
    ).toContain("quarantined for 15 days");
    expect(
      quarantineProblems([entry({ issue: "flaky" })], source, []).join(),
    ).toContain("issue must be");
    expect(
      quarantineProblems(
        [entry({ spec: "tests/e2e/other.spec.ts" })],
        source,
        [],
      ).join(),
    ).toContain("doesn't tag it");
  });

  it("refuses a tag without an entry", () => {
    expect(
      quarantineProblems([], () => null, ["tests/e2e/toolbar.spec.ts"]),
    ).toEqual([
      "tests/e2e/toolbar.spec.ts: tagged @quarantine without an entry in tests/quarantine.ts.",
    ]);
  });

  it("never quarantines durability, data-loss, security or unit tests", () => {
    const tag = `{ tag: "${QUARANTINE_TAG}" }`;
    for (const spec of [
      "tests/load/desktop-durability-soak.ts",
      "tests/e2e/soak.spec.ts",
      "tests/electron/quit-large-doc.spec.ts",
      "tests/electron/hardening.spec.ts",
      "tests/unit/lib/sharing/share-assets.test.ts",
    ]) {
      const problems = quarantineProblems(
        [entry({ spec, title: "x" })],
        () => `test("x", ${tag})`,
        [spec],
      );
      expect(problems.join()).toContain("never-quarantine list");
    }
    expect(
      quarantineProblems(
        [entry({ title: "T5 kill during migration" })],
        () => `test("T5 kill during migration", ${tag})`,
        ["tests/e2e/toolbar.spec.ts"],
      ).join(),
    ).toContain("never-quarantine list");
  });
});

describe("the Playwright projects", () => {
  const tagged = (pattern: unknown) =>
    (Array.isArray(pattern) ? pattern : [pattern]).some(
      (regex) => regex instanceof RegExp && regex.test(QUARANTINE_TAG),
    );

  it("every gating project skips quarantined tests; only `quarantine` runs them", () => {
    for (const project of config.projects ?? []) {
      if (project.name === "quarantine") {
        expect(tagged(project.grep)).toBe(true);
        expect(project.grepInvert).toBeUndefined();
      } else expect(tagged(project.grepInvert)).toBe(true);
    }
    expect(config.projects?.some((p) => p.name === "quarantine")).toBe(true);
  });

  it("the Electron suite skips them too", () => {
    expect(tagged(electronConfig.grepInvert)).toBe(true);
  });
});

describe("the CI summary", () => {
  it("lists each entry with its expiry and this run's outcome", () => {
    const report = {
      suites: [
        {
          title: "toolbar.spec.ts",
          file: "toolbar.spec.ts",
          specs: [
            {
              title: "toolbar",
              file: "toolbar.spec.ts",
              tests: [
                { results: [{ status: "failed" }, { status: "passed" }] },
              ],
            },
          ],
          suites: [
            {
              title: "group",
              file: "toolbar.spec.ts",
              specs: [
                {
                  title: "inside",
                  file: "toolbar.spec.ts",
                  tests: [{ results: [{ status: "passed" }] }],
                },
              ],
            },
          ],
        },
      ],
    };
    const results = outcomes(report);
    expect(results.get("toolbar.spec.ts :: toolbar")).toBe("flaky");
    expect(results.get("toolbar.spec.ts :: group")).toBe("passed");
    const text = summary(
      [entry(), entry({ title: "group", until: "2026-12-03" })],
      "2026-12-05",
      results,
    );
    expect(text).toContain("## Quarantined tests (2)");
    expect(text).toContain("| 2026-12-10 (5 d) | flaky |");
    expect(text).toContain("2026-12-03 **EXPIRED** | passed |");
    expect(summary([], "2026-12-05")).toContain("Nothing is tagged");
    expect(daysLeft("2026-12-10", "2026-12-05")).toBe(5);
  });
});
