import { expect, test } from "@playwright/test";

import { generateLargeDocument } from "@/tests/helpers/document-generators";
import { parsePerfShape } from "@/tests/helpers/perf-config";

import { type ArmP95, pairedRatio, runTrial } from "./helpers/typing-trial";

/**
 * The comments typing case (comments design §8, "Typing"; P4.10's merge
 * gate): typing p95 in a large document with 300 threads stays within 5%
 * of the same document with comments mounted and none. The page mounts
 * comments, and the whole comments UI, through the dev hook
 * (`window.__COMMENTS_TEST`), so it needs `next dev`, like the rest of
 * the `perf` project. Its own spec, so CI can run it in the `features`
 * perf leg beside the typing budget's; skipped unless `PERF_COMMENTS=1`
 * until it passes in every run (with #324: 0.957–1.082 over five runs;
 * with #381's click fix, a local median of 1.000 but 1.052 and 1.109 on
 * CI's perf runner).
 *
 * 500 headings by default, not §8's 1,000: a 1,000-heading document
 * (about 2.4 MB) was over the 2 MiB document cap every Hocus ran with
 * until #511 (8 MiB now), and the budget's baseline is the 500 run.
 */
const PERF_SHAPE = parsePerfShape(process.env.PERF_SHAPE);
const PERF_ROUNDS = Number(process.env.PERF_COMMENTS_ROUNDS ?? 5);
/**
 * Rounds added when the first ones look over budget, as in
 * `performance.spec.ts`: a clean run that drew a noisy sample gets a
 * second look, and a real regression stays over with twice the samples.
 */
const PERF_EXTRA_ROUNDS = Number(
  process.env.PERF_COMMENTS_EXTRA_ROUNDS ?? PERF_ROUNDS,
);
const PERF_COMMENTS_HEADINGS = Number(
  process.env.PERF_COMMENTS_HEADINGS ?? 500,
);
const PERF_COMMENTS_THREADS = Number(process.env.PERF_COMMENTS_THREADS ?? 300);
const PERF_COMMENTS_MAX_REGRESSION = Number(
  process.env.PERF_COMMENTS_MAX_REGRESSION ?? 0.05,
);

test.describe("typing latency with comments", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    process.env.PERF_COMMENTS !== "1",
    "the comments typing gate is not on in CI yet; PERF_COMMENTS=1 runs it",
  );

  test(`typing p95 with ${PERF_COMMENTS_THREADS} threads stays within ${PERF_COMMENTS_MAX_REGRESSION * 100}% (${PERF_COMMENTS_HEADINGS} headings, ${PERF_SHAPE})`, async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    const doc = generateLargeDocument(PERF_COMMENTS_HEADINGS, {
      shape: PERF_SHAPE,
    });
    // "off": comments mounted, no threads; "on": the same with threads.
    const trial = (arm: "off" | "on") =>
      runTrial(browser, {
        toolbar: true,
        doc,
        threads: arm === "on" ? PERF_COMMENTS_THREADS : 0,
      });
    for (const arm of ["off", "on"] as const) await trial(arm);
    const p95: ArmP95 = { off: [], on: [] };
    const rounds = async (count: number) => {
      for (let round = 0; round < count; round++) {
        const order =
          p95.on.length % 2 === 0
            ? (["off", "on"] as const)
            : (["on", "off"] as const);
        for (const arm of order) p95[arm].push(await trial(arm));
      }
    };
    await rounds(PERF_ROUNDS);
    if (pairedRatio(p95) > 1 + PERF_COMMENTS_MAX_REGRESSION) {
      await rounds(PERF_EXTRA_ROUNDS);
    }
    const ratio = pairedRatio(p95);
    console.log(
      `perf comments: off=${p95.off.map((v) => v.toFixed(1))} on=${p95.on.map((v) => v.toFixed(1))} paired ratio=${ratio.toFixed(3)}`,
    );
    expect(
      ratio,
      `${PERF_COMMENTS_THREADS} threads vs none, typing p95, median of ${p95.on.length} paired rounds`,
    ).toBeLessThanOrEqual(1 + PERF_COMMENTS_MAX_REGRESSION);
  });
});
