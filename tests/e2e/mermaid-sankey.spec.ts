/**
 * A Mermaid sankey at desktop width (#507). Every desktop page style and
 * width at its default text size gives the diagram host more than the
 * 480 px floor that keeps a phone's labels apart (in Linux's wider system
 * font too), except Compact at Narrow, where the same labels overlapped
 * too: there the preview scrolls a little. Elsewhere nothing
 * changes. Print fits the paper. The phone side is
 * `mobile/phone-sankey.spec.ts`.
 */
import { expect, test } from "@playwright/test";

import { ISSUE_SANKEY, openDiagram, sankeyLayout } from "./helpers/sankey";

for (const width of [1440, 1280, 820]) {
  test(`a sankey at ${width} px draws at its column's width, labels apart`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openDiagram(page, ISSUE_SANKEY);
    const layout = await sankeyLayout(page);
    expect(layout.overlaps).toEqual([]);
    expect(layout.host).toBeGreaterThan(480);
    expect(layout.preview.scroll).toBe(layout.preview.client);
    expect(layout.page).toBeLessThanOrEqual(0);
  });
}

test("Compact at Narrow keeps the labels apart and scrolls the preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDiagram(page, ISSUE_SANKEY);
  await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
  await page.evaluate(() =>
    window.__tinydocyPrefs?.setPage({ style: "compact", width: "narrow" }),
  );
  await expect
    .poll(async () => (await sankeyLayout(page)).overlaps)
    .toEqual([]);
  const layout = await sankeyLayout(page);
  expect(layout.host).toBe(480);
  expect(layout.preview.scroll).toBeGreaterThan(layout.preview.client);
  expect(layout.page).toBeLessThanOrEqual(0);
});

test("print fits a phone-drawn sankey to the paper", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDiagram(page, ISSUE_SANKEY);
  await expect.poll(async () => (await sankeyLayout(page)).host).toBe(480);
  await page.emulateMedia({ media: "print" });
  const printed = await page
    .locator(".mermaid-diagram__preview")
    .evaluate((el) => ({
      overflow: getComputedStyle(el).overflowX,
      fits:
        (el.querySelector("svg.pele-sankey")?.getBoundingClientRect().width ??
          Infinity) <= el.clientWidth,
    }));
  expect(printed).toEqual({ overflow: "visible", fits: true });
});
