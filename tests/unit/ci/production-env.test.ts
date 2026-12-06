/**
 * deploy/production.env holds the feature flags production turns on.
 * scripts/deploy.sh builds with it as `.env.production.local`, so its
 * `NEXT_PUBLIC_*` values are inlined into public JavaScript and the file is
 * in git: it may hold only the allowlisted build switches below, each a
 * short flag value, so a secret can never land there. Only deploy.sh and
 * CI's bundle fences (`scripts/production-flags.ts`, #475) may read it:
 * the e2e suites and the nightly production build run on the code defaults.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import {
  PRODUCTION_FLAGS_FILE as FLAGS_PATH,
  parseFlags,
} from "@/scripts/production-flags";

const ROOT = process.cwd();
const flagsSource = readFileSync(path.join(ROOT, FLAGS_PATH), "utf8");
const deployScript = readFileSync(path.join(ROOT, "scripts/deploy.sh"), "utf8");

/** Keys the file may set, with the values each may take. */
const ALLOWED: Record<string, readonly string[]> = {
  NEXT_PUBLIC_LIBRARY: ["0", "1"],
  // next.config.ts: My documents on this site's origin (owner, 2026-12-06).
  LIBRARY_ALLOW_SHARED_ORIGIN: ["1"],
  // Off in production until the owner decides (W10; next.config.ts refuses
  // it without LIBRARY_HOST unless the override is set too).
  NEXT_PUBLIC_LIBRARY_SHARING: ["0", "1"],
  LIBRARY_SHARING_ALLOW_SHARED_ORIGIN: ["0", "1"],
  NEXT_PUBLIC_SHARES: ["0", "1"],
  NEXT_PUBLIC_COMMENTS: ["on", "off"],
  NEXT_PUBLIC_DOC_CHIPS: ["0", "1"],
  NEXT_PUBLIC_PRESENCE: ["0", "1"],
  NEXT_PUBLIC_WEB_SETTINGS: ["0", "1"],
  NEXT_PUBLIC_TOUCH_ORGANISE: ["0", "1"],
  NEXT_PUBLIC_TABLET_INPUT: ["0", "1"],
  NEXT_PUBLIC_PROSE_AUTOCORRECT: ["on", "caps", "off"],
  NEXT_PUBLIC_PRODUCT_PAGES: ["0", "1"],
};

const git = (...args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd: ROOT });

describe(FLAGS_PATH, () => {
  const flags = parseFlags(flagsSource);

  it("sets only allowlisted keys, once each, to an allowed flag value", () => {
    expect(flags.length).toBeGreaterThan(0);
    const keys = flags.map(([key]) => key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [key, value] of flags) {
      expect({ key, allowed: key in ALLOWED }).toEqual({ key, allowed: true });
      expect({ key, value, ok: ALLOWED[key].includes(value) }).toEqual({
        key,
        value,
        ok: true,
      });
    }
  });

  it("never names a secret-shaped or server-side key", () => {
    for (const [key] of flags) {
      expect(key).not.toMatch(/SECRET|TOKEN|KEY|PASSWORD|WEBHOOK|HASH/);
      expect(key).not.toMatch(/^(HOCUS|SHARE|ASSET|DB|PURGE)_/);
    }
  });

  it("is tracked and never ignored as an env file", () => {
    expect(path.basename(FLAGS_PATH)).not.toMatch(/^\.env/);
    // check-ignore exits 1 when the path is not ignored.
    expect(git("check-ignore", "-q", FLAGS_PATH).exitCode).toBe(1);
  });

  it("is read only by scripts/deploy.sh and CI's bundle fences", () => {
    const readers = git(
      "grep",
      "-lF",
      "production.env",
      "--",
      ".",
      ":!*.md",
      ":!tests/unit/ci/",
      ":!deploy/",
      ":!ecosystem.config.cjs",
    )
      .stdout.toString()
      .split("\n")
      .filter(Boolean);
    // A file that names it only in comments doesn't read it.
    const inCode = readers.filter((file) =>
      readFileSync(path.join(ROOT, file), "utf8")
        .split("\n")
        .some(
          (line) =>
            line.includes("production.env") &&
            !/^\s*(\*|\/\/|\/\*|#)/.test(line),
        ),
    );
    // deploy.sh copies it, and so does CI's production-flags build, whose
    // checks read it through scripts/production-flags.ts.
    expect(inCode).toEqual([
      ".github/workflows/ci.yml",
      "scripts/deploy.sh",
      "scripts/production-flags.ts",
    ]);
    expect(
      readFileSync(path.join(ROOT, "ecosystem.config.cjs"), "utf8"),
    ).not.toMatch(/require\([^)]*production\.env/);
  });
});

describe("scripts/deploy.sh feature flags", () => {
  const copyHost = 'cp .env.production "$BUILD_DIR/"';
  const flagsVar = `flags="$BUILD_DIR/${FLAGS_PATH}"`;
  const copyFlags = 'cp "$flags" "$BUILD_DIR/.env.production.local"';
  const build = '(cd "$BUILD_DIR" && bun run build)';

  it("copies the commit's flags to .env.production.local before the build", () => {
    expect(deployScript).toContain(flagsVar);
    expect(deployScript).toContain(copyFlags);
    expect(deployScript.indexOf(copyHost)).toBeLessThan(
      deployScript.indexOf(copyFlags),
    );
    expect(deployScript.indexOf(copyFlags)).toBeLessThan(
      deployScript.indexOf(build),
    );
  });

  // From the build checkout, which is at the deployed commit: the live
  // checkout is fast-forwarded only after the build.
  it("reads the flags from the build checkout, never the live one", () => {
    const commands = deployScript
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .filter((line) => line.includes("production.env"));
    expect(commands).toEqual([flagsVar]);
  });

  // A revert of the file (or a rollback to a commit before it) must still
  // deploy: under `set -e` an unguarded copy would fail every later deploy.
  it("builds on the code defaults when the commit has no flags file", () => {
    const guard = 'if [ -f "$flags" ]; then';
    expect(deployScript).toContain(guard);
    expect(deployScript.indexOf(flagsVar)).toBeLessThan(
      deployScript.indexOf(guard),
    );
    expect(deployScript.indexOf(guard)).toBeLessThan(
      deployScript.indexOf(copyFlags),
    );
  });
});

describe("CI's production-flags build", () => {
  interface Step {
    name?: string;
    run?: string;
  }
  const ci = parse(
    readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as { jobs: Record<string, { steps?: Step[] }> };

  // The same file, the same target and the same build command as deploy.sh,
  // so the fences measure the build production ships.
  it("applies the flags as deploy.sh does, in the fences job only", () => {
    const copies = Object.entries(ci.jobs).flatMap(([job, { steps }]) =>
      (steps ?? [])
        .filter((step) => step.run?.includes(FLAGS_PATH))
        .map((step) => [job, step.run?.trim()]),
    );
    expect(copies).toEqual([
      ["fences", `cp ${FLAGS_PATH} .env.production.local`],
    ]);
  });
});
