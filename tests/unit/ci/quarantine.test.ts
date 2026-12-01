/**
 * Q6: the flake quarantine. Playwright's own listing of every test it
 * selects for `@quarantine` (a tag, the constant, or the word in a title;
 * both configs) agrees with the registry; the limits hold (5 tests, 14
 * days); nothing on the never-quarantine list, and nothing the
 * `quarantine` project can't run, is quarantined; every gating project
 * skips the tag; and the CI summary shows each entry with its expiry.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import config from "@/playwright.config";
import electronConfig from "@/playwright.electron.config";
import {
  daysLeft,
  outcomes,
  quarantineProblems,
  summary,
  type TaggedTest,
} from "@/scripts/quarantine";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";
import {
  QUARANTINE,
  QUARANTINE_TAG,
  type QuarantineEntry,
} from "@/tests/quarantine";

const ROOT = process.cwd();

type ListSuite = {
  title?: string;
  file?: string;
  specs?: { title: string; file: string }[];
  suites?: ListSuite[];
};

/**
 * This process's env without `JEST_WORKER_ID`: `bun test --parallel` sets it
 * in its workers, and Playwright then refuses to load any spec.
 */
function playwrightEnv(): NodeJS.ProcessEnv {
  const { JEST_WORKER_ID: _, ...env } = process.env;
  return env;
}

/** Every test a config selects for `@quarantine`, as Playwright lists it. */
function listTagged(configFile: string, testDir: string): TaggedTest[] {
  const run = spawnSync(
    "bun",
    [
      "playwright",
      "test",
      "-c",
      configFile,
      "--list",
      "--grep",
      QUARANTINE_TAG,
      "--reporter=json",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...playwrightEnv(), QUARANTINE_LIST: "1", CI: "" },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const report = JSON.parse(run.stdout) as {
    suites?: ListSuite[];
    errors?: { message?: string }[];
  };
  // "No tests found" is the only error a clean listing may have (nothing is
  // tagged). Anything else, such as a spec that fails to load, would hide
  // its tags from this check.
  const errors = (report.errors ?? []).map((error) => error.message ?? "");
  expect(
    errors.filter((message) => !message.includes("No tests found")),
  ).toEqual([]);
  const found = new Map<string, TaggedTest>();
  const walk = (suite: ListSuite, titles: string[]) => {
    const here =
      suite.title && !suite.file?.endsWith(suite.title)
        ? [...titles, suite.title]
        : titles;
    for (const spec of suite.specs ?? []) {
      const test = {
        spec: path.posix.join(testDir, spec.file.split(path.sep).join("/")),
        titles: [...here, spec.title],
      };
      found.set(`${test.spec}\u0000${test.titles.join("\u0000")}`, test);
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return [...found.values()];
}

/** Whether the `quarantine` project runs `spec` (its match and ignores). */
function runsInQuarantine(spec: string): boolean {
  const project = config.projects?.find((p) => p.name === "quarantine");
  const testDir = (config.testDir ?? "tests/e2e").replace(/^\.\//, "");
  if (!project || !spec.startsWith(`${testDir}/`)) return false;
  const relative = spec.slice(testDir.length + 1);
  const globs = (value: unknown) =>
    (Array.isArray(value) ? value : value ? [value] : []).map(
      (pattern) => new Bun.Glob(String(pattern)),
    );
  return (
    globs(project.testMatch).some((glob) => glob.match(relative)) &&
    !globs(project.testIgnore).some((glob) => glob.match(relative))
  );
}

const test = (spec: string, ...titles: string[]): TaggedTest => ({
  spec,
  titles,
});

const entry = (overrides: Partial<QuarantineEntry> = {}): QuarantineEntry => ({
  spec: "tests/e2e/toolbar.spec.ts",
  title: "toolbar",
  issue: "#1",
  since: "2026-12-01",
  until: "2026-12-10",
  ...overrides,
});

const inScope = () => true;

describe("the quarantine registry", () => {
  it("agrees with every test Playwright selects for @quarantine, in both configs", () => {
    const tagged = [
      ...listTagged("playwright.config.ts", "tests/e2e"),
      ...listTagged("playwright.electron.config.ts", "tests/electron"),
    ];
    expect(quarantineProblems(QUARANTINE, tagged, runsInQuarantine)).toEqual(
      [],
    );
  }, 120_000);

  it("counts tagged tests, not files, against the limit of 5", () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      test("tests/e2e/toolbar.spec.ts", "toolbar", `case ${i}`),
    );
    expect(quarantineProblems([entry()], six, inScope)).toContain(
      "6 tests quarantined; at most 5.",
    );
    expect(quarantineProblems([entry()], six.slice(0, 5), inScope)).toEqual([]);
  });

  it("refuses more than 14 days, an until before since, and a bad issue", () => {
    const tagged = [test("tests/e2e/toolbar.spec.ts", "toolbar")];
    expect(
      quarantineProblems(
        [entry({ until: "2026-12-16" })],
        tagged,
        inScope,
      ).join(),
    ).toContain("quarantined for 15 days");
    expect(
      quarantineProblems(
        [entry({ until: "2026-11-30" })],
        tagged,
        inScope,
      ).join(),
    ).toContain("quarantined for -1 days");
    expect(
      quarantineProblems([entry({ issue: "flaky" })], tagged, inScope).join(),
    ).toContain("issue must be");
  });

  it("refuses an entry nothing is tagged for, and a tagged test without an entry", () => {
    expect(quarantineProblems([entry()], [], inScope).join()).toContain(
      "no test with this title is tagged",
    );
    expect(
      quarantineProblems(
        [],
        [
          test(
            "tests/e2e/toolbar.spec.ts",
            "toolbar has @quarantine in its title",
          ),
        ],
        inScope,
      ).join(),
    ).toContain("without an entry in tests/quarantine.ts");
    // An entry may name the test or any describe around it.
    expect(
      quarantineProblems(
        [entry({ title: "group" })],
        [test("tests/e2e/toolbar.spec.ts", "group", "inside")],
        inScope,
      ),
    ).toEqual([]);
  });

  it("refuses specs the quarantine project doesn't run (library, perf, local, desktop, pwa, Electron)", () => {
    for (const spec of [
      "tests/e2e/library-sidebar.spec.ts",
      "tests/e2e/performance.spec.ts",
      "tests/e2e/local/editor-seams.spec.ts",
      "tests/e2e/desktop-seams.spec.ts",
      "tests/e2e/pwa-offline.spec.ts",
      "tests/electron/settings.spec.ts",
    ]) {
      expect(runsInQuarantine(spec), spec).toBe(false);
      expect(
        quarantineProblems(
          [entry({ spec, title: "x" })],
          [test(spec, "x")],
          runsInQuarantine,
        ).join(),
      ).toContain("would run nowhere");
    }
    expect(runsInQuarantine("tests/e2e/toolbar.spec.ts")).toBe(true);
  });

  it("never quarantines durability, data-loss, security or unit tests", () => {
    for (const spec of [
      "tests/load/desktop-durability-soak.ts",
      "tests/e2e/soak.spec.ts",
      "tests/electron/quit-large-doc.spec.ts",
      "tests/electron/hardening.spec.ts",
      "tests/unit/lib/sharing/share-assets.test.ts",
    ]) {
      expect(
        quarantineProblems(
          [entry({ spec, title: "x" })],
          [test(spec, "x")],
          inScope,
        ).join(),
      ).toContain("never-quarantine list");
    }
    expect(
      quarantineProblems(
        [],
        [test("tests/e2e/toolbar.spec.ts", "T5 kill during migration")],
        inScope,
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

  it("no workflow sets QUARANTINE_LIST (it would lift the filter from the gate)", () => {
    const dir = path.join(ROOT, ".github/workflows");
    const mentions = readdirSync(dir).filter((name) =>
      readFileSync(path.join(dir, name), "utf8").includes("QUARANTINE_LIST"),
    );
    expect(mentions).toEqual([]);
  });

  describe("QUARANTINE_LIST=1 (the listing above, and running one by hand)", () => {
    afterEach(() => {
      delete process.env.QUARANTINE_LIST;
      resetModules();
    });

    it("lifts the filter from every project in both configs", async () => {
      process.env.QUARANTINE_LIST = "1";
      const web = (
        await importFresh<{ default: typeof config }>("@/playwright.config")
      ).default;
      const desktop = (
        await importFresh<{ default: typeof electronConfig }>(
          "@/playwright.electron.config",
        )
      ).default;
      for (const project of web.projects ?? [])
        expect(project.grepInvert, project.name).toBeUndefined();
      expect(desktop.grepInvert).toBeUndefined();
    });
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
