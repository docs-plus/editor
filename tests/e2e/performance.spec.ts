import { expect, test } from "@playwright/test";

import { generateLargeDocument } from "@/tests/helpers/document-generators";
import { parsePerfHeadings, parsePerfShape } from "@/tests/helpers/perf-config";
import { writeReport } from "@/tests/helpers/report-writer";

import { median } from "./helpers/perf-observer";
import {
  type ArmP95,
  PERF_CPU_THROTTLE,
  pairedRatio,
  runTrial,
} from "./helpers/typing-trial";

const PERF_HEADINGS = parsePerfHeadings(process.env.PERF_HEADINGS, [10, 50]);
const PERF_SHAPE = parsePerfShape(process.env.PERF_SHAPE);
const PERF_ROUNDS = Number(process.env.PERF_ROUNDS ?? 7);
/**
 * Rounds added when the first `PERF_ROUNDS` look over budget; the verdict
 * then uses every round. A clean run that drew a noisy sample gets a second
 * look; a real regression stays over the budget with twice the samples.
 */
const PERF_EXTRA_ROUNDS = Number(process.env.PERF_EXTRA_ROUNDS ?? PERF_ROUNDS);
const PERF_MAX_REGRESSION = Number(process.env.PERF_MAX_REGRESSION ?? 0.1);

const perfResults: Array<{
  /** The attempt (`testInfo.retry`): the trend keeps a retried test's last. */
  retry: number;
  label: string;
  headingCount: number;
  shape: string;
  off: number;
  on: number;
  /** Median of the per-round on/off ratios: the verdict. */
  ratio: number;
  /** Rounds actually run: PERF_ROUNDS, plus PERF_EXTRA_ROUNDS if it was close. */
  roundsRun: number;
  rounds: { off: number[]; on: number[] };
}> = [];

test.describe("typing latency", () => {
  // Serial: trials must not compete with each other for CPU.
  test.describe.configure({ mode: "serial" });

  test.afterAll(() => {
    writeReport(`perf-report-${Date.now()}.json`, {
      timestamp: new Date().toISOString(),
      shape: PERF_SHAPE,
      configuredRounds: PERF_ROUNDS,
      configuredExtraRounds: PERF_EXTRA_ROUNDS,
      cpuThrottle: PERF_CPU_THROTTLE,
      maxRegression: PERF_MAX_REGRESSION,
      results: perfResults,
    });
  });

  for (const n of PERF_HEADINGS) {
    test(`typing p95 with the toolbar stays within budget (${n} headings, ${PERF_SHAPE})`, async ({
      browser,
    }) => {
      // Up to PERF_ROUNDS + PERF_EXTRA_ROUNDS rounds of two trials each.
      test.setTimeout(600_000);
      // One document for every trial: the generator is random, and trials
      // typing into different documents differed more than the arms did.
      const doc = generateLargeDocument(n, { shape: PERF_SHAPE });
      // A discarded warm-up trial per arm: the first trials of a run were
      // slower (browser and server caches), which taxed whichever arm ran
      // them.
      for (const arm of ["off", "on"] as const) {
        await runTrial(browser, { toolbar: arm === "on", doc });
      }
      const p95: ArmP95 = { off: [], on: [] };
      const runRounds = async (count: number) => {
        for (let i = 0; i < count; i++) {
          // Alternate which arm goes first, across both batches.
          const order =
            p95.off.length % 2 === 0
              ? (["off", "on"] as const)
              : (["on", "off"] as const);
          for (const arm of order) {
            p95[arm].push(
              await runTrial(browser, { toolbar: arm === "on", doc }),
            );
          }
        }
      };
      const budget = 1 + PERF_MAX_REGRESSION;
      await runRounds(PERF_ROUNDS);
      if (pairedRatio(p95) > budget && PERF_EXTRA_ROUNDS > 0) {
        console.log(
          `perf ${n} headings: ratio ${pairedRatio(p95).toFixed(3)} over ${budget} after ${PERF_ROUNDS} rounds; running ${PERF_EXTRA_ROUNDS} more`,
        );
        await runRounds(PERF_EXTRA_ROUNDS);
      }
      const off = median(p95.off);
      const on = median(p95.on);
      const ratio = pairedRatio(p95);
      console.log(
        `perf ${n} headings: off=${p95.off.map((v) => v.toFixed(1))} on=${p95.on.map((v) => v.toFixed(1))} median off=${off.toFixed(1)} on=${on.toFixed(1)} paired ratio=${ratio.toFixed(3)}`,
      );
      perfResults.push({
        // The trend keeps only a retried test's last attempt.
        retry: test.info().retry,
        label: `${n} headings (${PERF_SHAPE})`,
        headingCount: n,
        shape: PERF_SHAPE,
        off,
        on,
        ratio,
        roundsRun: p95.on.length,
        rounds: p95,
      });
      expect(
        ratio,
        `toolbar-on vs off p95, median of ${p95.on.length} paired rounds (medians ${on.toFixed(1)} vs ${off.toFixed(1)} ms)`,
      ).toBeLessThanOrEqual(budget);
    });
  }
});
