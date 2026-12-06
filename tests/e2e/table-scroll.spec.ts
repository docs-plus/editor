/**
 * The table column floor at desktop width (#505): a table that fits keeps
 * the page's width as before, stored column widths win, column resizing
 * and cell selection still work in the scrolling wrapper, a new column
 * widens the floor, and print fits the page instead of scrolling. The
 * phone side is `mobile/phone-table-scroll.spec.ts`.
 */
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { EditorPage } from "./helpers/editor-page";

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (value: string, colwidth: number[] | null = null) => ({
  type: "tableCell",
  attrs: { colwidth },
  content: [{ type: "paragraph", content: [text(value)] }],
});

const table = (
  cols: number,
  widths: (number | null)[] = [],
  rows = 2,
): JSONContent => ({
  type: "table",
  content: Array.from({ length: rows }, (_, r) => ({
    type: "tableRow",
    content: Array.from({ length: cols }, (_, c) => {
      const width = widths[c];
      return cell(`Cell ${r}${c}`, width ? [width] : null);
    }),
  })),
});

const doc = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Tables")] },
    ...blocks,
    { type: "paragraph", content: [text("After.")] },
  ],
});

async function open(page: Page, content: JSONContent) {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(content);
  await expect(
    page.locator(".tiptap .tableWrapper table").first(),
  ).toBeVisible();
}

const sizes = (page: Page, index = 0) =>
  page.evaluate((i) => {
    const wrapper = document.querySelectorAll<HTMLElement>(
      ".tiptap .tableWrapper",
    )[i];
    const t = wrapper?.querySelector("table");
    if (!wrapper || !t) throw new Error("no table");
    return {
      wrapper: wrapper.clientWidth,
      scroll: wrapper.scrollWidth,
      table: t.getBoundingClientRect().width,
      cols: [...t.querySelectorAll("tr:first-child > *")].map(
        (c) => c.getBoundingClientRect().width,
      ),
    };
  }, index);

test.describe("table column floor at desktop width (#505)", () => {
  test("a table that fits keeps the page's width and does not scroll", async ({
    page,
  }) => {
    await open(page, doc(table(3)));
    const s = await sizes(page);
    expect(Math.abs(s.table - s.wrapper)).toBeLessThanOrEqual(1);
    expect(s.scroll).toBe(s.wrapper);
  });

  test("stored column widths keep their sizes, past the page too", async ({
    page,
  }) => {
    await open(page, doc(table(3, [150, 150, 150]), table(4, [600, 600])));
    const fixed = await sizes(page, 0);
    for (const width of fixed.cols) expect(Math.round(width)).toBe(150);

    // Two stored columns wider than the page and two without: those keep
    // their floor and the wrapper scrolls; the page does not.
    const mixed = await sizes(page, 1);
    expect(Math.round(mixed.cols[0] ?? 0)).toBe(600);
    expect(Math.round(mixed.cols[1] ?? 0)).toBe(600);
    expect(mixed.cols[2]).toBeGreaterThan(100);
    expect(mixed.scroll).toBeGreaterThan(mixed.wrapper);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });

  test("a new column raises the floor until the table scrolls", async ({
    page,
  }) => {
    await open(page, doc(table(3)));
    await page.locator(".tiptap td").first().click();
    for (let i = 0; i < 6; i += 1) {
      await page.evaluate(() =>
        window.__tiptap_editor?.chain().focus().addColumnAfter().run(),
      );
    }
    const s = await sizes(page);
    expect(s.cols).toHaveLength(9);
    expect(s.scroll).toBeGreaterThan(s.wrapper);
    // Every column the same, none under the floor of about 12 letters.
    for (const width of s.cols) expect(width).toBeGreaterThan(100);
  });

  test("dragging a column border resizes it", async ({ page }) => {
    await open(page, doc(table(3)));
    const first = page.locator(".tiptap td").first();
    const box = await first.boundingBox();
    if (!box) throw new Error("no cell");
    const x = box.x + box.width - 1;
    const y = box.y + box.height / 2;
    await page.mouse.move(x - 10, y);
    await page.mouse.move(x, y);
    await expect(page.locator(".tiptap.resize-cursor")).toBeVisible();
    await page.mouse.down();
    await page.mouse.move(x + 120, y, { steps: 5 });
    await page.mouse.up();
    const widths = await page.evaluate(() => {
      const out: (number[] | null)[] = [];
      window.__tiptap_editor?.state.doc.descendants((node) => {
        if (node.type.name === "tableCell") out.push(node.attrs.colwidth);
        return true;
      });
      return out;
    });
    expect(widths[0]?.[0]).toBeGreaterThan(Math.round(box.width) + 100);
  });

  test("dragging across cells selects them", async ({ page }) => {
    await open(page, doc(table(3)));
    const cells = page.locator(".tiptap td");
    const from = await cells.nth(0).boundingBox();
    const to = await cells.nth(4).boundingBox();
    if (!from || !to) throw new Error("no cells");
    await page.mouse.move(from.x + 10, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 10, to.y + to.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator(".tiptap .selectedCell")).toHaveCount(4);
  });

  test("print fits a wide table to the page instead of scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, doc(table(6)));
    const screen = await sizes(page);
    expect(screen.scroll).toBeGreaterThan(screen.wrapper);
    await page.emulateMedia({ media: "print" });
    const paper = await sizes(page);
    expect(Math.abs(paper.table - paper.wrapper)).toBeLessThanOrEqual(1);
    expect(
      await page
        .locator(".tiptap .tableWrapper")
        .evaluate((el) => getComputedStyle(el).overflowX),
    ).toBe("visible");
  });
});
