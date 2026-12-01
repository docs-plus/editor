/**
 * Q9: the update-snapshots workflow makes the Linux visual baselines and
 * hands them back as an artifact. It runs only by hand, holds a read-only
 * token, never pushes, comments or opens a pull request, and the baseline
 * set stays within the test strategy's 40 images (§1.8). Once committed,
 * the baselines are exactly the images the spec compares.
 */
import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { PAGE_STYLE_IDS, PAGE_WIDTHS } from "@/lib/prefs/schema";

type Step = {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
};
type Job = {
  permissions?: Record<string, string>;
  steps?: Step[];
  "runs-on"?: string;
};

const workflow = parse(
  readFileSync(
    path.resolve(process.cwd(), ".github/workflows/update-snapshots.yml"),
    "utf8",
  ),
) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};

const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);

const ci = parse(
  readFileSync(path.resolve(process.cwd(), ".github/workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, Job> };

const SNAPSHOTS = path.resolve(
  process.cwd(),
  "tests/e2e/visual-baselines.spec.ts-snapshots",
);

/** Every image the spec compares, as Playwright names them on Linux. */
const EXPECTED_SNAPSHOTS = [
  ...(["light", "dark"] as const).flatMap((theme) =>
    ["desktop", "phone"].map((size) => `classic-${theme}-${size}`),
  ),
  ...PAGE_STYLE_IDS.flatMap((style) =>
    PAGE_WIDTHS.map((width) => `page-${style}-${width}`),
  ),
].map((name) => `${name}-chromium-linux.png`);

describe("update-snapshots workflow", () => {
  it("runs only when started by hand, on the shards' pinned runner image", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    for (const job of Object.values(workflow.jobs))
      expect(job["runs-on"]).toBe("ubuntu-24.04");
    // The Playwright shards that compare them run on the same image.
    expect(ci.jobs.e2e?.["runs-on"]).toBe("ubuntu-24.04");
  });

  it("holds a read-only token and never writes to the repository", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(workflow.jobs))
      expect(job.permissions).toEqual({ contents: "read" });
    for (const step of steps) {
      expect(step.run ?? "").not.toMatch(/\bgit (push|commit)\b|\bgh\b/);
      expect(JSON.stringify(step)).not.toContain("secrets.");
    }
  });

  it("writes every visual baseline and uploads them as an artifact", () => {
    const write = steps.find((step) => step.name === "Write baselines");
    expect(write?.run).toContain("tests/e2e/visual-baselines.spec.ts");
    expect(write?.run).toContain("--update-snapshots=all");
    const upload = steps.find((step) => step.name === "Upload baselines");
    expect(upload?.with?.path).toBe(
      "tests/e2e/visual-baselines.spec.ts-snapshots/",
    );
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
  });

  // Until the first set lands (made by this workflow on main), there is
  // no folder and the spec skips; once there is, it must be complete.
  it.skipIf(!existsSync(SNAPSHOTS))(
    "commits exactly the images the spec compares, no more and no fewer",
    () => {
      expect(readdirSync(SNAPSHOTS).sort()).toEqual(
        [...EXPECTED_SNAPSHOTS].sort(),
      );
    },
  );

  it("keeps the baseline set within 40 images", () => {
    const classic = 2 * 2; // light and dark, desktop and phone
    expect(
      classic + PAGE_STYLE_IDS.length * PAGE_WIDTHS.length,
    ).toBeLessThanOrEqual(40);
  });
});
