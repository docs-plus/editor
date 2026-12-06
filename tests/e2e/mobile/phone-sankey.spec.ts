/**
 * A Mermaid sankey on a phone (#507): Pele lays a diagram out at its
 * host's width and shrank a sankey to fit 308 px, so its node labels ran
 * over each other and the next column. Its host now keeps at least 480 px
 * and the preview scrolls sideways; the page never does.
 * Runs in the `mobile` project (Pixel 7) at the issue's 390 × 844. The
 * desktop side is `mermaid-sankey.spec.ts`.
 */
import { expect, test } from "@playwright/test";

import { ISSUE_SANKEY, openDiagram, sankeyLayout } from "../helpers/sankey";

test.use({ viewport: { width: 390, height: 844 } });

test("a sankey keeps its labels apart and scrolls inside its preview", async ({
  page,
}) => {
  await openDiagram(page, ISSUE_SANKEY);
  // Pele redraws from its resize observer once the host has its width.
  await expect
    .poll(async () => (await sankeyLayout(page)).overlaps)
    .toEqual([]);
  const layout = await sankeyLayout(page);
  expect(layout.labels).toBe(6);
  expect(layout.host).toBe(480);

  // Never clipped: the whole picture is reachable by scrolling the
  // preview, and the page itself does not scroll.
  expect(layout.svgWidth).toBeGreaterThanOrEqual(480);
  expect(layout.preview.scroll).toBeGreaterThan(layout.preview.client);
  expect(layout.page).toBeLessThanOrEqual(0);
  const preview = page.locator(".mermaid-diagram__preview");
  await preview.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  const svg = await page.locator("svg.pele-sankey").boundingBox();
  if (!svg) throw new Error("no sankey");
  expect(svg.x + svg.width).toBeLessThanOrEqual(390);
});

test("a wide system font keeps the labels apart too", async ({ page }) => {
  // Linux's system font (DejaVu Sans) is as wide as Verdana; at 420 px
  // their labels crossed the Planned walk node. Forced here so macOS runs
  // catch it too.
  await openDiagram(page, ISSUE_SANKEY);
  await page
    .locator(".mermaid-diagram__diagram")
    .evaluate((el) =>
      el.style.setProperty("--pele-font", "Verdana, 'DejaVu Sans', sans-serif"),
    );
  await expect
    .poll(async () => (await sankeyLayout(page)).overlaps)
    .toEqual([]);
  expect((await sankeyLayout(page)).host).toBe(480);
});

test("other diagram types keep the phone's width", async ({ page }) => {
  await openDiagram(
    page,
    "timeline\n  title Milestones\n  2025 : Title-first schema\n  2026 : Section drag",
  );
  const host = await page
    .locator(".mermaid-diagram__diagram")
    .evaluate((el) => ({ host: el.clientWidth, page: innerWidth }));
  expect(host.host).toBeLessThan(host.page);
  const preview = await page
    .locator(".mermaid-diagram__preview")
    .evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(preview).toBe(0);
});
