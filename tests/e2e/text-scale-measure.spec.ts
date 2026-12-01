/**
 * Measurement, not a gate (phones and tablets design §8, PR M27): whether
 * the touch ladder and the phone bar hold at Android's OS text scale
 * (`<meta name="text-scale" content="scale">` makes `rem` follow it; stood
 * in for by the root font size) and at 200% browser zoom on a 375 px phone
 * (a 188 px layout viewport). Run with `TEXT_SCALE_MEASURE=1`; it prints a
 * table and fails nothing. The result decides whether v1 adopts the meta.
 */
import { type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "./helpers/a11y";

test.skip(!process.env.TEXT_SCALE_MEASURE, "set TEXT_SCALE_MEASURE=1");
test.use({ hasTouch: true, isMobile: true });

const TOUCH_WIDTHS = [1440, 1224, 1096, 920, 824, 768];

const overflow = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const small = Array.from(
      el.querySelectorAll<HTMLElement>("[data-toolbar-item]"),
    ).filter((item) => {
      if (!item.checkVisibility()) return false;
      const r = item.getBoundingClientRect();
      return r.width < 44 || r.height < 44 || r.right > window.innerWidth + 1;
    }).length;
    return { over: el.scrollWidth - el.clientWidth, small };
  }, selector);

const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

test("text scale and 200% zoom", async ({ page }) => {
  test.setTimeout(120_000);
  const rows: string[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await openToolbarTestDoc(page);
  for (const scale of [100, 130, 200]) {
    await page.evaluate((s) => {
      document.documentElement.style.fontSize = `${s}%`;
    }, scale);
    for (const width of [...TOUCH_WIDTHS, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      const selector =
        width < 768
          ? '[role="toolbar"][data-variant="docked"]'
          : '[role="toolbar"][data-variant="fixed"]';
      const fit = await overflow(page, selector);
      rows.push(
        `text ${scale}% @${width}: ${fit ? `overflow ${fit.over}px, ${fit.small} cells under 44 or off screen` : "no toolbar"}`,
      );
    }
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  // 200% browser zoom on a 375×812 phone: a 188×406 layout viewport.
  await page.setViewportSize({ width: 188, height: 406 });
  await frames(page);
  const bar = await overflow(page, '[role="toolbar"][data-variant="docked"]');
  const pageOver = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  rows.push(
    `zoom 200% @375 (188px): bar overflow ${bar?.over}px, ${bar?.small} cells off screen; page overflow ${pageOver}px`,
  );
  console.log(rows.join("\n"));
});
