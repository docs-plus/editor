/**
 * The table column floor (#505) applies only in a page column narrower
 * than any desktop page (a container query on the wrapper, under 29em of its text).
 * Desktop keeps today's layout: a 9-column table fills the page with
 * equal columns and does not scroll, in every page style, width and text
 * size. Stored column widths win, a table wider than the page scrolls in
 * its wrapper (never the page), column resizing and cell selection still
 * work, a narrow desktop window gets the floor like a phone, and print
 * fits the page. The phone side is `mobile/phone-table-scroll.spec.ts`.
 */
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { PAGE_STYLE_IDS, PAGE_WIDTHS, TEXT_SIZES } from "@/lib/prefs/schema";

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

/** Today's layout: the table fills its wrapper in equal columns, no scroll. */
async function expectTodaysLayout(page: Page, label: string) {
  const s = await sizes(page);
  expect(s.scroll, `${label}: no sideways scroll`).toBe(s.wrapper);
  expect(Math.abs(s.table - s.wrapper), `${label}: page width`).toBeLessThan(
    1.5,
  );
  const share = s.table / s.cols.length;
  for (const width of s.cols) {
    expect(Math.abs(width - share), `${label}: equal columns`).toBeLessThan(
      1.5,
    );
  }
}

const setPage = (page: Page, slot: Record<string, string | number>) =>
  page.evaluate((next) => {
    const prefs = window.__tinydocyPrefs;
    if (!prefs) throw new Error("no prefs runtime");
    const { size, ...rest } = next;
    prefs.setPage(rest as never);
    if (typeof size === "number") prefs.setPageKnob("size", size as never);
  }, slot);

/** Two frames: the prefs applier and layout have run. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

test.describe("desktop keeps today's table layout (#505)", () => {
  for (const viewport of [1280, 1440]) {
    for (const width of ["standard", "narrow"] as const) {
      test(`at ${viewport} px in Default/${width}, a 9-column table does not scroll`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: viewport, height: 900 });
        await open(page, doc(table(9)));
        await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
        await setPage(page, { style: "default", width });
        await expect
          .poll(() =>
            page.evaluate(() => document.documentElement.dataset.pageWidth),
          )
          .toBe(width === "standard" ? undefined : width);
        await settle(page);
        await expectTodaysLayout(page, `${viewport} default/${width}`);
      });
    }
  }

  test("every page style, width and text size keeps it at 1280 px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, doc(table(9)));
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    for (const style of PAGE_STYLE_IDS) {
      for (const width of PAGE_WIDTHS) {
        await setPage(page, { style, width });
        await settle(page);
        await expectTodaysLayout(page, `${style}/${width}`);
      }
    }
    // The narrowest page: Narrow at each text size (14 px is the smallest).
    for (const size of TEXT_SIZES) {
      await setPage(page, { style: "default", width: "narrow", size });
      await settle(page);
      await expectTodaysLayout(page, `default/narrow at ${size} px`);
    }
  });

  test("a table that fits keeps the page's width and does not scroll", async ({
    page,
  }) => {
    await open(page, doc(table(3)));
    await expectTodaysLayout(page, "3 columns");
  });

  test("stored column widths keep their sizes, past the page too", async ({
    page,
  }) => {
    await open(page, doc(table(3, [150, 150, 150]), table(4, [600, 600])));
    const fixed = await sizes(page, 0);
    for (const width of fixed.cols) expect(Math.round(width)).toBe(150);

    // Two stored columns wider than the page: they keep 600 px and the
    // wrapper scrolls to them; the page does not.
    const mixed = await sizes(page, 1);
    expect(Math.round(mixed.cols[0] ?? 0)).toBe(600);
    expect(Math.round(mixed.cols[1] ?? 0)).toBe(600);
    expect(mixed.scroll).toBeGreaterThan(mixed.wrapper);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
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
});

test.describe("a narrow page column gets the floor (#505)", () => {
  test("a narrow desktop window keeps whole-word columns and scrolls the table", async ({
    page,
  }) => {
    // Not a phone: no touch, no mobile viewport. The query is on the
    // page column, so a narrow window gets the floor too.
    await page.setViewportSize({ width: 440, height: 900 });
    await open(page, doc(table(9)));
    const s = await sizes(page);
    expect(s.wrapper).toBeLessThan(400);
    expect(s.scroll).toBeGreaterThan(s.wrapper);
    for (const width of s.cols) expect(width).toBeGreaterThan(100);
  });

  test("a large text size in a mid-width window gets the floor", async ({
    page,
  }) => {
    // 600 px at 32 px text: the column is about 31rem but under 29em of
    // its own text, so words keep whole columns instead of one letter a
    // line (#519 review).
    await page.setViewportSize({ width: 600, height: 900 });
    await open(page, doc(table(7)));
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    await setPage(page, { style: "default", width: "standard", size: 32 });
    await settle(page);
    const s = await sizes(page);
    expect(s.scroll).toBeGreaterThan(s.wrapper);
    for (const width of s.cols) expect(width).toBeGreaterThan(200);
  });

  test("a new column raises the floor until the table scrolls", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, doc(table(2)));
    expect((await sizes(page)).scroll).toBe((await sizes(page)).wrapper);
    await page.locator(".tiptap td").first().click();
    // ProseMirror reads the click's DOM selection a frame later; a command
    // run before that acts at the old selection (the end of the document).
    await expect
      .poll(() =>
        page.evaluate(() => window.__tiptap_editor?.isActive("tableCell")),
      )
      .toBe(true);
    for (let i = 0; i < 4; i += 1) {
      const added = await page.evaluate(
        () =>
          window.__tiptap_editor?.chain().focus().addColumnAfter().run() ??
          false,
      );
      expect(added).toBe(true);
    }
    const s = await sizes(page);
    expect(s.cols).toHaveLength(6);
    expect(s.scroll).toBeGreaterThan(s.wrapper);
    // Every column the same, none under the floor of about 12 letters.
    for (const width of s.cols) expect(width).toBeGreaterThan(100);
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
