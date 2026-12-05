/**
 * Phone budgets (phones and tablets design §6.2, PR M28), on a production
 * build as phones get it (`MOBILE_PERF_BASE_URL`, `next start`): a Pixel 7
 * with 4× CPU throttling and a Fast 4G network, cold cache, median of
 * five runs, each budget with 1.5× slack (exact numbers are checked on
 * the reference devices before Gate 5). Runs nightly in the `mobile-perf`
 * project; never against tiny.docs.plus.
 *
 * Not here yet: the warm (service worker) load, the web library's home
 * (W-rows) and the typing p95 at 4× CPU (a `performance.spec.ts` variant).
 */
import { type CDPSession, expect, type Page, test } from "@playwright/test";

import { budget } from "@/tests/helpers/time-budget";

const RUNS = 5;
const SLACK = 1.5;
/**
 * §6.2 targets on the mid-range Android, in ms. The cold load is mostly the
 * throttled network; the Aa sheet's first frame is CPU alone, and 4× on a
 * shared runner is two to three times slower than 4× on the Mac that set
 * it, so only that budget is scaled for CI (time-budget.ts).
 */
const BUDGET = {
  skeletonLcp: 2500,
  firstEditable: 4000,
  aaSheetFirstFrame: 100,
} as const;

/** Close to Chrome DevTools' "Fast 4G" preset. */
const FAST_4G = {
  offline: false,
  latency: 150,
  downloadThroughput: (9 * 1024 * 1024) / 8,
  uploadThroughput: (1.5 * 1024 * 1024) / 8,
};

test.skip(({ browserName }) => browserName !== "chromium", "CDP throttling");

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

async function throttle(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", FAST_4G);
  return cdp;
}

/** Records when the editor first becomes editable, from navigation start. */
const EDITABLE_PROBE = () => {
  const w = window as unknown as { __firstEditable?: number };
  const check = () => {
    if (w.__firstEditable !== undefined) return true;
    if (document.querySelector('.tiptap[contenteditable="true"]')) {
      w.__firstEditable = performance.now();
      return true;
    }
    return false;
  };
  new MutationObserver((_records, observer) => {
    if (check()) observer.disconnect();
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["contenteditable"],
  });
};

async function largestContentfulPaint(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        new PerformanceObserver((list) => {
          const entries = list.getEntries();
          resolve(entries[entries.length - 1]?.startTime ?? Number.NaN);
        }).observe({ type: "largest-contentful-paint", buffered: true });
      }),
  );
}

test("cold load: skeleton LCP and the first editable document", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const lcp: number[] = [];
  const editable: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    // A new context per run: an empty HTTP cache.
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } =
      test.info().project.use;
    const context = await browser.newContext({
      baseURL,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    await page.addInitScript(EDITABLE_PROBE);
    await throttle(page);
    await page.goto("/");
    await expect(page.locator('.tiptap[contenteditable="true"]')).toBeVisible({
      timeout: 60_000,
    });
    lcp.push(await largestContentfulPaint(page));
    editable.push(
      await page.evaluate(
        () =>
          (window as unknown as { __firstEditable?: number }).__firstEditable ??
          Number.NaN,
      ),
    );
    await context.close();
  }
  const result = { lcp: median(lcp), firstEditable: median(editable) };
  test.info().annotations.push({
    type: "mobile-perf",
    description: `LCP ${lcp.map(Math.round).join(", ")} ms; first editable ${editable.map(Math.round).join(", ")} ms`,
  });
  console.log(`mobile-perf cold load (median of ${RUNS})`, result);
  expect(result.lcp).toBeLessThanOrEqual(BUDGET.skeletonLcp * SLACK);
  expect(result.firstEditable).toBeLessThanOrEqual(
    BUDGET.firstEditable * SLACK,
  );
});

test("the Aa sheet's first frame after a tap, its chunk already fetched", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/");
  const bar = page.locator("[data-mobile-bar]");
  await expect(bar).toBeVisible({ timeout: 60_000 });
  const aa = bar.getByRole("button", { name: "Text format" });
  const sheet = page.getByRole("dialog", { name: "Text format" });
  // Warm the sheet's chunk with one open, then measure throttled opens.
  await aa.tap();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await throttle(page);

  const frames: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    await page.evaluate(() => {
      const w = window as unknown as { __tap?: number; __frame?: number };
      w.__tap = undefined;
      w.__frame = undefined;
      document.addEventListener(
        "pointerdown",
        () => {
          w.__tap = performance.now();
        },
        { capture: true, once: true },
      );
      const watch = () => {
        if (document.querySelector('[role="dialog"]')) {
          requestAnimationFrame(() => {
            w.__frame = performance.now();
          });
          return;
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    });
    await aa.tap();
    await expect(sheet).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __frame?: number }).__frame,
        ),
      )
      .toBeGreaterThan(0);
    frames.push(
      await page.evaluate(() => {
        const w = window as unknown as { __tap: number; __frame: number };
        return w.__frame - w.__tap;
      }),
    );
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
  const result = median(frames);
  console.log(
    `mobile-perf Aa sheet first frame (median of ${RUNS})`,
    Math.round(result),
    "ms",
  );
  // budget() triples this on CI runners (about 190 ms there, 50–64 ms on an
  // M-series Mac), so it catches a slowdown of about 2.5× or more, not drift.
  expect(result).toBeLessThanOrEqual(budget(BUDGET.aaSheetFirstFrame * SLACK));
});
