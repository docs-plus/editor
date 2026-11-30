import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

const root = join(import.meta.dir, "..", "..", "..");

/**
 * The daily refresh (`docs-plus-extensions.yml`) fails visibly, naming the
 * patch, when a patch holds a package back or no longer applies, instead
 * of opening a pull request with Tiptap split across versions:
 * `bun update` never moves a patched package ("kept … (patched)") and
 * exits 0 (see `tiptap-patches.test.ts`).
 */
describe("docs.plus refresh guards the patches", () => {
  type Step = { id?: string; name?: string; if?: string; run?: string };
  const workflow = parse(
    readFileSync(
      join(root, ".github/workflows/docs-plus-extensions.yml"),
      "utf8",
    ),
  ) as { jobs: { verify: { steps: Step[] } } };
  const steps = workflow.jobs.verify.steps;
  const at = (name: string) => steps.findIndex((step) => step.name === name);
  const update = steps[at("Update @docs.plus extensions and Tiptap peers")];
  const check = steps[at("Check no patch holds a package back")];
  const reinstall = steps[at("Reinstall from the updated lockfile")];

  it("keeps bun update's output and its exit code", () => {
    expect(update.run).toContain("set -o pipefail");
    expect(update.run).toContain('tee "$RUNNER_TEMP/update.log"');
    expect(update.run).toContain('tee -a "$RUNNER_TEMP/update.log"');
  });

  it("checks for held-back patches on every run, right after the update", () => {
    expect(at("Check no patch holds a package back")).toBe(
      at("Update @docs.plus extensions and Tiptap peers") + 1,
    );
    expect(check.if).toBeUndefined();
    expect(check.run).toContain("(patched, v?");
    expect(check.run).toContain("::error title=Patch holds back");
    expect(check.run).toContain("::error title=Tiptap split across versions");
    // Nested copies count: the whole tree, package roots only.
    expect(check.run).toContain(
      "find node_modules -path '*/@tiptap/*/package.json'",
    );
    expect(check.run).toContain("node_modules/@tiptap/[^/]+/package\\.json$");
  });

  it("reinstalls from the new lockfile before staging, naming a broken patch", () => {
    expect(at("Reinstall from the updated lockfile")).toBeLessThan(
      at("Stage update and PR body"),
    );
    expect(reinstall.if).toBe("steps.diff.outputs.changed == 'true'");
    expect(reinstall.run).toContain("set -o pipefail");
    expect(reinstall.run).toContain(
      "bun install --frozen-lockfile --ignore-scripts",
    );
    expect(reinstall.run).toContain("failed to apply patchfile");
    expect(reinstall.run).toContain("::error title=Patch no longer applies");
  });
});
