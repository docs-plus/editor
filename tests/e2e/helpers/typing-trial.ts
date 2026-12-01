import { type Browser, expect } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { EditorPage } from "./editor-page";
import {
  collectKeystrokeLatencies,
  injectKeystrokeTimer,
  median,
  percentile,
  waitForMainThreadIdle,
} from "./perf-observer";

/**
 * One typing trial of the `perf` project (`performance.spec.ts`,
 * `comments-perf.spec.ts`): a fresh context types into a document and
 * reports its p95 keystroke latency.
 */

export const PERF_CPU_THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
export const KEYSTROKES = 220;
/** Leading keystrokes dropped from each trial: first-use JIT and layout cost. */
export const WARMUP_KEYSTROKES = 20;

export type ArmP95 = { off: number[]; on: number[] };

/**
 * The verdict statistic: each round types both arms back to back, so the
 * ratio within a round cancels the runner's drift across rounds (CI history:
 * sd 0.037 against 0.051 for the ratio of the two arms' medians).
 */
export function pairedRatio(p95: ArmP95): number {
  return median(p95.on.map((on, round) => on / p95.off[round]));
}

export interface TrialOptions {
  toolbar: boolean;
  /** The same document for every trial of a test, so both arms type into it. */
  doc: JSONContent;
  /** Mount comments and seed this many threads first (the comments case). */
  threads?: number;
}

/** One fresh-context typing run; returns the p95 keystroke latency in ms. */
export async function runTrial(
  browser: Browser,
  opts: TrialOptions,
): Promise<number> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    if (!opts.toolbar) {
      await page.addInitScript(() => {
        window.__TOOLBAR_OFF = true;
      });
    }
    if (opts.threads !== undefined) {
      await page.addInitScript(() => {
        window.__COMMENTS_TEST = true;
      });
    }
    await injectKeystrokeTimer(page);
    const editorPage = new EditorPage(page);
    await editorPage.goto();
    await editorPage.waitForSync();
    await editorPage.setContent(opts.doc);
    // A refused document turns read-only and would record no keystrokes.
    await editorPage.expectSavedToServer();
    // Each arm waits for its own end state: the toolbar mounted or gone.
    const toolbar = page.getByRole("toolbar", {
      name: "Formatting",
      exact: true,
    });
    if (opts.toolbar) await expect(toolbar).toBeVisible();
    else await expect(page.getByRole("toolbar")).toHaveCount(0);
    if (opts.threads !== undefined) {
      // Both arms load the controller; only the threads differ.
      await page.waitForFunction(() => window.__comments !== undefined);
      expect(await page.evaluate(() => window.__comments?.ready())).toBe(true);
      const made = await page.evaluate(
        (count) => window.__comments?.seed(count) ?? 0,
        opts.threads,
      );
      expect(made, "threads seeded").toBe(opts.threads);
      await editorPage.expectSavedToServer();
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", {
      rate: PERF_CPU_THROTTLE,
    });
    await page.click(".tiptap p");
    // Both arms start from a quiet page: click-triggered work has drained.
    // No forced GC here: it put the next major GC near the same keystroke
    // in every trial, a cluster of slow keys right at the p95 rank.
    await waitForMainThreadIdle(page);
    await collectKeystrokeLatencies(page);
    await page.keyboard.type("a".repeat(KEYSTROKES), { delay: 10 });
    const samples = await collectKeystrokeLatencies(page);
    // The keys reached the server too: a refusal mid-run names its cause.
    await editorPage.expectSavedToServer();
    expect(samples.length, "keystroke samples").toBe(KEYSTROKES);
    return percentile(samples.slice(WARMUP_KEYSTROKES), 95);
  } finally {
    await context.close();
  }
}
