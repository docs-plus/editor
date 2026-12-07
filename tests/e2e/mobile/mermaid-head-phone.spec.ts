/**
 * The folded Mermaid head on a phone (#515), in the `mobile` project
 * (Pixel 7, touch) and `mobile-webkit` (iPhone 15). Touch shows the head's
 * actions as icons on 44 px targets; the summary used to wrap onto two
 * lines beside them, more at 390 px. It is one line now, truncated with
 * an ellipsis, and Show source stays whole and tappable, right to left
 * too.
 */
import { expect, test } from "@playwright/test";

import {
  expectOneRowHead,
  measureHead,
  mermaidDiagram,
  openMermaidDoc,
} from "../helpers/mermaid";

for (const look of ["new", "classic"] as const) {
  for (const dark of [false, true]) {
    test(`${look}, ${dark ? "dark" : "light"}: the folded head is one row with a 44 px Show source`, async ({
      page,
      browserName,
    }) => {
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      await openMermaidDoc(page, look, dark);
      const block = mermaidDiagram(page);
      await block.getByRole("button", { name: "Hide source" }).tap();
      await expect(block).toHaveAttribute("data-source", "folded");

      for (const rtl of [false, true]) {
        await page.evaluate(
          (dir) => document.documentElement.setAttribute("dir", dir),
          rtl ? "rtl" : "ltr",
        );
        // The device's own width, then 390 px.
        for (const width of [null, 390]) {
          if (width) await page.setViewportSize({ width, height: 800 });
          const layout = await measureHead(block);
          expectOneRowHead(layout, { rtl, minTarget: 44, browserName });
          expect(layout.actionLabels).toEqual([]);
          if (width === 390) {
            expect(layout.summary.textWidth).toBeGreaterThan(
              layout.summary.clientWidth,
            );
          }
        }
      }

      await block.getByRole("button", { name: "Show source" }).tap();
      await expect(block).toHaveAttribute("data-source", "open");
    });
  }
}
