/**
 * Touch organise (phones and tablets design §5.2–§5.4, PR M22), dark behind
 * `NEXT_PUBLIC_TOUCH_ORGANISE=1`: the outline on phones as a left sheet
 * from the Aa sheet, each row's ⋯ (Fold, Move up, Move down), no drag on
 * phones, long-press drag on touch tablets, a tab strip a finger can
 * swipe, and the in-editor section handle hidden on touch. Skipped unless
 * the dev server was started with the flag (`data-touch-organise` on
 * <html>). Raw CDP touch events stand in for a finger.
 */
import {
  type CDPSession,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

import { openToolbarTestDoc, setTheme } from "./helpers/a11y";

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 1180, height: 820 };
const SCREENS = process.env.TOUCH_ORGANISE_SCREENS_DIR;

test.use({ hasTouch: true, isMobile: true, viewport: PHONE });
test.skip(({ browserName }) => browserName !== "chromium", "CDP touch");

const outline = (page: Page) => page.locator(".outline-panel");
const row = (page: Page, title: string) =>
  outline(page).locator(".toc-sidebar-item-row", { hasText: title });
const rowMenu = (page: Page, title: string) =>
  row(page, title).locator(".toc-sidebar-row-menu");
const menu = (page: Page) => page.locator("[data-outline-row-menu]");

/** Top-level heading texts after the title, in document order. */
const sectionOrder = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    const out: string[] = [];
    editor.state.doc.forEach((node, _pos, index) => {
      if (index > 0 && node.type.name === "heading") out.push(node.textContent);
    });
    return out;
  });

async function openDoc(page: Page) {
  await openToolbarTestDoc(page);
  const on = await page.evaluate(() =>
    document.documentElement.hasAttribute("data-touch-organise"),
  );
  test.skip(!on, "needs NEXT_PUBLIC_TOUCH_ORGANISE=1");
  // Next's dev indicator sits over the phone bar's first cell.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    const h = (level: number, text: string) => ({
      type: "heading",
      attrs: { level },
      content: [{ type: "text", text }],
    });
    const p = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    editor.commands.setContent({
      type: "doc",
      content: [
        h(1, "Plan"),
        h(2, "Budget"),
        p("Numbers."),
        h(3, "Travel"),
        p("Trains."),
        h(2, "Timeline"),
        p("Dates."),
        h(2, "Risks"),
        p("Weather."),
      ],
    });
    editor.commands.blur();
  });
}

/** Phones: the Aa sheet's Document section opens the outline. */
async function openPhoneOutline(page: Page) {
  const bar = page.locator("[data-mobile-bar]");
  await bar.getByRole("button", { name: "Text format" }).tap();
  const sheet = page.getByRole("dialog", { name: "Text format" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Toggle outline" }).tap();
  await expect(sheet).toBeHidden();
  await expect(outline(page)).toBeVisible();
  await expect(row(page, "Timeline")).toBeVisible();
  // The 200 ms slide-in.
  await outline(page).evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished)),
  );
}

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error("not laid out");
  return b;
}

async function touch(
  cdp: CDPSession,
  points: { x: number; y: number }[],
  holdMs = 0,
) {
  const [first, ...rest] = points;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [first],
  });
  if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs));
  for (const point of rest) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [point],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

const steps = (from: { x: number; y: number }, dx: number, dy: number) =>
  Array.from({ length: 11 }, (_, i) => ({
    x: from.x + (dx * i) / 10,
    y: from.y + (dy * i) / 10,
  }));

test.describe("phones", () => {
  test("the outline opens from the Aa sheet as a left sheet with 44 px targets and no drag", async ({
    page,
  }) => {
    await openDoc(page);
    await openPhoneOutline(page);
    const panel = await box(outline(page));
    expect(panel.x).toBe(0);
    expect(panel.width).toBeLessThanOrEqual(Math.min(PHONE.width * 0.85, 360));
    for (const title of ["Budget", "Timeline", "Risks"]) {
      expect((await box(row(page, title))).height).toBeGreaterThanOrEqual(48);
      const button = await box(rowMenu(page, title));
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(button.height).toBeGreaterThanOrEqual(44);
      await expect(
        row(page, title).locator(".toc-sidebar-drag-handle"),
      ).toBeHidden();
    }
    // A sheet: a 44 px close button.
    const close = outline(page).getByRole("button", { name: "Close outline" });
    const c = await box(close);
    expect(Math.min(c.width, c.height)).toBeGreaterThanOrEqual(44);
    // The title has no ⋯: it never moves.
    await expect(
      row(page, "Plan").locator(".toc-sidebar-row-menu"),
    ).toHaveCount(0);
    await close.tap();
    await expect(outline(page)).toBeHidden();
  });

  test("⋯ › Move up moves the section in one undo step, says so, and keeps focus on ⋯", async ({
    page,
  }) => {
    await openDoc(page);
    await openPhoneOutline(page);
    await rowMenu(page, "Timeline").tap();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).getByRole("menuitem")).toHaveCount(2);
    await menu(page).getByRole("menuitem", { name: "Move up" }).tap();
    await expect(menu(page)).toBeHidden();
    expect(await sectionOrder(page)).toEqual([
      "Timeline",
      "Budget",
      "Travel",
      "Risks",
    ]);
    await expect(
      page.getByRole("status").filter({ hasText: "Moved" }),
    ).toHaveText("Moved “Timeline” above “Budget”.");
    // The outline rebuilds in the new order, focus back on the row's ⋯.
    await expect(
      outline(page).locator(".toc-sidebar-item-row").nth(1),
    ).toContainText("Timeline");
    await expect(rowMenu(page, "Timeline")).toBeFocused();
    await expect(outline(page)).toBeVisible();

    await page.evaluate(() => window.__tiptap_editor?.commands.undo());
    expect(await sectionOrder(page)).toEqual([
      "Budget",
      "Travel",
      "Timeline",
      "Risks",
    ]);
  });

  test("Move up is unavailable on the first section, with the reason", async ({
    page,
  }) => {
    await openDoc(page);
    await openPhoneOutline(page);
    await rowMenu(page, "Budget").tap();
    const up = menu(page).getByRole("menuitem", { name: /Move up/ });
    await expect(up).toHaveAttribute("aria-disabled", "true");
    await expect(menu(page)).toContainText("Already first at this level.");
    await expect(
      menu(page).getByRole("menuitem", { name: "Fold section" }),
    ).toBeVisible();
  });

  test("a read-only document offers no moves", async ({ page }) => {
    await openDoc(page);
    await openPhoneOutline(page);
    await page.evaluate(() => window.__tiptap_editor?.setEditable(false));
    await rowMenu(page, "Timeline").tap();
    for (const name of ["Move up", "Move down"]) {
      await expect(
        menu(page).getByRole("menuitem", { name: new RegExp(name) }),
      ).toHaveAttribute("aria-disabled", "true");
    }
  });

  test("a swipe on the tab strip scrolls it instead of dragging a tab", async ({
    page,
  }) => {
    await openDoc(page);
    // Enough tabs to overflow the strip.
    for (let i = 0; i < 6; i++) {
      await page
        .getByRole("button", { name: /new (tab|document)/i })
        .first()
        .click();
    }
    const strip = page.locator(".tab-bar-tabs");
    await expect
      .poll(() => strip.evaluate((el) => el.scrollWidth > el.clientWidth))
      .toBe(true);
    await strip.evaluate((el) => {
      el.scrollLeft = 0;
    });
    const order = () =>
      page
        .locator(".tab-bar-tab-title")
        .evaluateAll((els) => els.map((el) => el.textContent));
    const before = await order();
    const strip0 = await box(strip);
    const cdp = await page.context().newCDPSession(page);
    const start = {
      x: strip0.x + strip0.width - 40,
      y: strip0.y + strip0.height / 2,
    };
    await touch(cdp, steps(start, -220, 0));
    await expect
      .poll(() => strip.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
    expect(await order()).toEqual(before);
    await expect(page.locator(".tab-bar-tab-wrapper--dragging")).toHaveCount(0);
  });

  test("the editor's section drag handle never shows for a finger", async ({
    page,
  }) => {
    await openDoc(page);
    await page.locator(".tiptap h2", { hasText: "Timeline" }).tap();
    await expect(page.locator(".heading-drag-wrapper")).toHaveCSS(
      "display",
      "none",
    );
  });

  for (const theme of ["light", "dark"] as const) {
    test(`screenshots: the outline sheet and its ⋯ menu (${theme})`, async ({
      page,
    }) => {
      test.skip(!SCREENS, "set TOUCH_ORGANISE_SCREENS_DIR");
      await setTheme(page, theme);
      await openDoc(page);
      await openPhoneOutline(page);
      await page.screenshot({
        path: `${SCREENS}/phone-390-outline-${theme}.png`,
      });
      await rowMenu(page, "Timeline").tap();
      await expect(menu(page)).toBeVisible();
      await menu(page).evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      await page.screenshot({
        path: `${SCREENS}/phone-390-row-menu-${theme}.png`,
      });
    });
  }
});

test.describe("touch tablets", () => {
  test.use({ viewport: TABLET });

  async function openTabletOutline(page: Page) {
    await openDoc(page);
    const toggle = page.getByRole("button", { name: "Toggle outline" });
    if (!(await outline(page).isVisible())) {
      if (await toggle.isVisible()) await toggle.tap();
    }
    await expect(row(page, "Timeline")).toBeVisible();
  }

  test("the handle is visible, and a finger drags only after a 250 ms press", async ({
    page,
  }) => {
    await openTabletOutline(page);
    const handle = row(page, "Risks").locator(".toc-sidebar-drag-handle");
    await expect(handle).toBeVisible();
    expect(await handle.evaluate((el) => getComputedStyle(el).opacity)).toBe(
      "1",
    );
    const h = await box(handle);
    const target = await box(row(page, "Budget"));
    const start = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    // Onto Budget's centre (the title above it is no drop target).
    const dy = target.y + target.height / 2 - start.y;
    const cdp = await page.context().newCDPSession(page);

    // A quick move is a scroll, never a drag.
    await touch(cdp, steps(start, 0, dy));
    await page.waitForTimeout(300);
    expect(await sectionOrder(page)).toEqual([
      "Budget",
      "Travel",
      "Timeline",
      "Risks",
    ]);

    // A press of 300 ms, then the move: Risks lands above Budget.
    await touch(cdp, steps(start, 0, dy), 320);
    await expect
      .poll(() => sectionOrder(page))
      .toEqual(["Risks", "Budget", "Travel", "Timeline"]);
  });

  test("one finger gesture starts exactly one drag", async ({ page }) => {
    await openTabletOutline(page);
    // Each drag start mounts one ghost in dnd-kit's overlay.
    await page.evaluate(() => {
      const w = window as unknown as { __starts: number };
      w.__starts = 0;
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (
              node instanceof Element &&
              (node.matches(".toc-sidebar-drag-ghost") ||
                node.querySelector(".toc-sidebar-drag-ghost"))
            )
              w.__starts++;
      }).observe(document.body, { subtree: true, childList: true });
    });
    const handle = row(page, "Risks").locator(".toc-sidebar-drag-handle");
    const h = await box(handle);
    const target = await box(row(page, "Budget"));
    const start = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    const cdp = await page.context().newCDPSession(page);
    await touch(
      cdp,
      steps(start, 0, target.y + target.height / 2 - start.y),
      320,
    );
    await expect
      .poll(() => sectionOrder(page))
      .toEqual(["Risks", "Budget", "Travel", "Timeline"]);
    expect(
      await page.evaluate(
        () => (window as unknown as { __starts: number }).__starts,
      ),
    ).toBe(1);
  });

  test("a mouse (or trackpad) still drags after 5 px, with no press", async ({
    page,
  }) => {
    await openTabletOutline(page);
    const h = await box(row(page, "Risks").locator(".toc-sidebar-drag-handle"));
    const target = await box(row(page, "Budget"));
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2, target.y + target.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect
      .poll(() => sectionOrder(page))
      .toEqual(["Risks", "Budget", "Travel", "Timeline"]);
  });

  test("screenshots: rows on a touch tablet (light)", async ({ page }) => {
    test.skip(!SCREENS, "set TOUCH_ORGANISE_SCREENS_DIR");
    await setTheme(page, "light");
    await openTabletOutline(page);
    await page.screenshot({ path: `${SCREENS}/tablet-1180-outline-light.png` });
  });

  test("screenshots: rows on a touch tablet (dark)", async ({ page }) => {
    test.skip(!SCREENS, "set TOUCH_ORGANISE_SCREENS_DIR");
    await setTheme(page, "dark");
    await openTabletOutline(page);
    await page.screenshot({ path: `${SCREENS}/tablet-1180-outline-dark.png` });
  });
});
