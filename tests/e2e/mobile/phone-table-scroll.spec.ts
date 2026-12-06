/**
 * Tables on a phone (#505): a table with several columns keeps its words
 * whole and scrolls sideways inside its own wrapper, never the page. Under
 * `table-layout: fixed` cells ignore `min-width`, so before the column
 * floor (`extensions/table-span/column-floor.ts`, `table-node.scss`) five
 * columns were squeezed to 68 px and words split mid-letter ("Guid/es").
 * Runs in the `mobile` project (Pixel 7) at the issue's 390 × 844.
 */
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { PAGE_STYLE_IDS, TEXT_SIZES } from "@/lib/prefs/schema";

import { EditorPage } from "../helpers/editor-page";
import { type Look, lookMarker } from "../helpers/look";

test.use({ viewport: { width: 390, height: 844 } });

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (value: string, header: boolean): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  content: [{ type: "paragraph", content: [text(value)] }],
});

/** The issue's words, five columns as the showcase's Roadmap table has. */
const ROWS = [
  ["Area", "Owner", "Guides", "Planning", "Requirement"],
  [
    "Teacher interviews",
    "Faster photo matching",
    "Guides",
    "Planning",
    "Requirement",
  ],
];

const TABLE_DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Tables")] },
    {
      type: "table",
      content: ROWS.map((row, i) => ({
        type: "tableRow",
        content: row.map((value) => cell(value, i === 0)),
      })),
    },
    { type: "paragraph", content: [text("After the table.")] },
  ],
};

async function openTable(page: Page, look: Look) {
  await page.addInitScript((marker) => {
    localStorage.setItem("tinydocy-look", marker);
  }, lookMarker(look));
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(TABLE_DOC);
  await expect(page.locator(".tiptap .tableWrapper table")).toBeVisible();
}

/** Each word in a cell drawn on more than one line, with its line count. */
const brokenWords = (page: Page) =>
  page.evaluate(() => {
    const broken: string[] = [];
    const cells = document.querySelectorAll(
      ".tiptap .tableWrapper :is(td, th)",
    );
    for (const cell of cells) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.textContent ?? "";
        for (const match of value.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const tops = new Set(
            [...range.getClientRects()].map((r) => Math.round(r.top)),
          );
          if (tops.size > 1) broken.push(`${match[0]} (${tops.size} lines)`);
        }
      }
    }
    return broken;
  });

/** The wrapper's and the page's sideways overflow. */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const wrapper = document.querySelector<HTMLElement>(
      ".tiptap .tableWrapper",
    );
    if (!wrapper) throw new Error("no table wrapper");
    return {
      table: wrapper.scrollWidth - wrapper.clientWidth,
      page: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

test.describe("tables on a phone (#505)", () => {
  test("classic: words stay whole and the table scrolls in its wrapper", async ({
    page,
  }) => {
    await openTable(page, "classic");
    expect(
      await page.evaluate(() => document.documentElement.dataset.pageStyle),
    ).toBe("classic");
    expect(await brokenWords(page)).toEqual([]);
    const { table, page: pageOverflow } = await overflow(page);
    expect(table).toBeGreaterThan(0);
    expect(pageOverflow).toBeLessThanOrEqual(0);

    // It scrolls by itself: the last column comes into view.
    const wrapper = page.locator(".tiptap .tableWrapper");
    await wrapper.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    expect(await wrapper.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    const last = page.locator(".tiptap .tableWrapper th").last();
    const box = await last.boundingBox();
    if (!box) throw new Error("no header cell");
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });

  test("new look: words stay whole at every text size and style, the page never scrolls", async ({
    page,
  }) => {
    await openTable(page, "new");
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    for (const size of TEXT_SIZES) {
      await page.evaluate(
        (s) => window.__tinydocyPrefs?.setPageKnob("size", s),
        size,
      );
      await expect
        .poll(() =>
          // Default's own size (16) writes no attribute.
          page.evaluate(
            () => document.documentElement.dataset.textSize ?? "16",
          ),
        )
        .toBe(String(size));
      expect(await brokenWords(page), `text size ${size}`).toEqual([]);
      const { table, page: pageOverflow } = await overflow(page);
      expect(table, `text size ${size}`).toBeGreaterThan(0);
      expect(pageOverflow, `text size ${size}`).toBeLessThanOrEqual(0);
    }
    // Each style's own font, size and letter spacing (Legible's are wider).
    for (const style of PAGE_STYLE_IDS) {
      await page.evaluate(
        (s) => window.__tinydocyPrefs?.setPage({ style: s }),
        style,
      );
      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.dataset.pageStyle),
        )
        .toBe(style);
      // A style's font may load only now.
      await page.evaluate(() => document.fonts.ready);
      expect(await brokenWords(page), style).toEqual([]);
      expect((await overflow(page)).page, style).toBeLessThanOrEqual(0);
    }
  });

  test("typing in a cell past the edge keeps the caret's column in view", async ({
    page,
  }) => {
    await openTable(page, "new");
    const last = page.locator(".tiptap .tableWrapper td").last();
    await last.locator("p").evaluate((p) => {
      p.scrollIntoView({ block: "center", inline: "nearest" });
    });
    await last.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" docs");
    await expect(last).toHaveText("Requirement docs");
    const box = await last.boundingBox();
    if (!box) throw new Error("no cell");
    expect(box.x).toBeLessThan(390);
    expect(box.x + box.width).toBeGreaterThan(0);
    expect((await overflow(page)).page).toBeLessThanOrEqual(0);
  });
});
