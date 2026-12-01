/**
 * Responsive ladder (spec §4.6, §8 D go criterion): the fixed row fits its
 * width (`scrollWidth <= clientWidth` ±1px) at every tier, in each slot
 * context, for mouse and touch; collapsed groups leave the roving order;
 * phones get the docked bar instead (44×44 cells, Aa on screen).
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "./helpers/a11y";
import { CHUNK_MARKERS, holdChunk } from "./helpers/lazy-chunk";

const MOUSE_WIDTHS = [1440, 1280, 1128, 1024, 1008, 900, 860, 840, 768];
const TOUCH_WIDTHS = [1440, 1224, 1096, 920, 824, 768];
const CONTEXTS = ["paragraph", "heading", "codeBlock", "table"] as const;
/**
 * Real iPad windows (phones and tablets §4.4, M27), portrait then
 * landscape: iPad 10th gen / Air 11" (820×1180), Pro 11" (834×1194),
 * Pro 12.9" (1024×1366), Pro 13" M4 / Air 13" (1032×1376), the 9.7"
 * class in landscape (1024×768) and iPad mini in landscape (1133×744).
 * iPad mini portrait (744) gets the phone bar (§4.1), checked below.
 */
const IPAD_SIZES: readonly (readonly [number, number])[] = [
  [820, 1180],
  [834, 1194],
  [1024, 1366],
  [1032, 1376],
  [1180, 820],
  [1194, 834],
  [1366, 1024],
  [1376, 1032],
  [1024, 768],
  [1133, 744],
];

const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');

/** Adds one block of each context after the title, then a table. */
async function seedContexts(page: Page) {
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    editor
      .chain()
      .focus()
      .insertContentAt(editor.state.doc.content.size, [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Section" }],
        },
        {
          type: "codeBlock",
          attrs: { language: "typescript" },
          content: [{ type: "text", text: "const a = 1" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
      ])
      .insertTable({ rows: 2, cols: 2 })
      .run();
  });
}

/** Puts the caret in the first node of `type` after the title. */
async function caretIn(page: Page, type: (typeof CONTEXTS)[number]) {
  await page.evaluate((name) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (pos < 0 && at > 0 && node.type.name === name) pos = at;
    });
    if (pos < 0) throw new Error(`no ${name}`);
    // Into the node's first textblock (a table's first cell paragraph).
    const inner = name === "table" ? pos + 3 : pos + 1;
    editor.chain().focus().setTextSelection(inner).run();
  }, type);
  const kind = type === "codeBlock" ? "code" : type;
  await expect(page.locator('[data-slot="context-slot"]')).toHaveAttribute(
    "data-kind",
    kind,
  );
}

/**
 * The fixed word each visible stand-in draws (`::after`, CSS only), by
 * its accessible name; "" when it draws none.
 */
const standInWords = (page: Page) =>
  row(page).evaluate((el) =>
    Object.fromEntries(
      Array.from(
        el.querySelectorAll<HTMLElement>(
          "[data-collapse-standin] [data-toolbar-item]",
        ),
      )
        .filter((item) => item.checkVisibility())
        .map((item) => {
          const content = getComputedStyle(item, "::after").content;
          const word = /^"([^"]*)"/.exec(content)?.[1] ?? "";
          return [item.getAttribute("aria-label") ?? "", word];
        })
        .filter(([, word]) => word),
    ),
  );

async function expectRowFits(page: Page, label: string) {
  const fit = await row(page).evaluate((el) => {
    const items = Array.from(
      el.querySelectorAll<HTMLElement>("[data-toolbar-item]"),
    ).filter((item) => item.checkVisibility());
    return {
      scroll: el.scrollWidth,
      client: el.clientWidth,
      stops: items.filter((item) => item.getAttribute("tabindex") === "0")
        .length,
    };
  });
  expect(
    fit.scroll,
    `${label}: scrollWidth ≤ clientWidth + 1`,
  ).toBeLessThanOrEqual(fit.client + 1);
  expect(fit.stops, `${label}: one Tab stop`).toBe(1);
}

/**
 * M10: remembers the widest Insert face ("Code block") before load, so the
 * T1 row is measured with the face the threshold must hold (A5).
 */
async function rememberWidestInsertFace(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "tinydocy-choices",
      JSON.stringify({
        v: 1,
        slots: { insertKind: { last: "codeBlock", recent: [] } },
      }),
    );
  });
}

/** Simplified toolbar (A15): remembers the compact row before load. */
async function rememberSimplified(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({
        v: 1,
        slots: { toolbarDensity: { last: "simple", recent: [] } },
      }),
    );
  });
}

async function sweep(
  page: Page,
  widths: readonly (number | readonly [number, number])[],
  tag: string,
) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openToolbarTestDoc(page);
  await seedContexts(page);
  for (const context of CONTEXTS) {
    await caretIn(page, context);
    for (const size of widths) {
      const [width, height] = typeof size === "number" ? [size, 900] : size;
      await page.setViewportSize({ width, height });
      // The ladder is pure CSS; the stamp pass runs on the next frame.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(resolve)),
      );
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(resolve)),
      );
      await expectRowFits(page, `${tag} ${context} @${width}×${height}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

test("mouse: the row fits at every tier and context", async ({ page }) => {
  await sweep(page, MOUSE_WIDTHS, "mouse");
});

test("mouse: the row fits with the widest Insert face remembered", async ({
  page,
}) => {
  await rememberWidestInsertFace(page);
  await sweep(page, [1440, 1300, 1290, 1281, ...MOUSE_WIDTHS], "mouse+face");
});

test("simplified: the row fits at every tier and context", async ({ page }) => {
  await rememberSimplified(page);
  await sweep(page, MOUSE_WIDTHS, "mouse simplified");
});

test.describe("touch", () => {
  test.use({ hasTouch: true });

  test("simplified: the row fits at every touch tier and context", async ({
    page,
  }) => {
    await rememberSimplified(page);
    await sweep(page, TOUCH_WIDTHS, "touch simplified");
  });

  test("the row fits at every touch tier and context", async ({ page }) => {
    await sweep(page, TOUCH_WIDTHS, "touch");
  });

  test("the row fits with the widest Insert face remembered", async ({
    page,
  }) => {
    await rememberWidestInsertFace(page);
    await sweep(page, [1600, 1560, ...TOUCH_WIDTHS], "touch+face");
  });

  test("iPad sizes: the row fits in both orientations and every context", async ({
    page,
  }) => {
    await sweep(page, IPAD_SIZES, "iPad");
  });

  test("iPad sizes, simplified: the row fits in both orientations", async ({
    page,
  }) => {
    await rememberSimplified(page);
    await sweep(page, IPAD_SIZES, "iPad simplified");
  });

  // §4.1: iPad mini portrait is below 768px, so it gets the phone bar.
  test("iPad mini portrait (744): the docked bar, 44px cells, no overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 744, height: 1133 });
    await openToolbarTestDoc(page);
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toHaveAttribute("data-variant", "docked");
    await expect(page.locator('[data-variant="fixed"]')).toHaveCount(0);
    const small = await bar.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLElement>("[data-toolbar-item]"))
        .filter((item) => item.checkVisibility())
        .map((item) => ({
          name: item.getAttribute("aria-label") ?? item.textContent ?? "",
          ...item.getBoundingClientRect().toJSON(),
        }))
        .filter(
          (rect) => rect.width < 44 || rect.height < 44 || rect.right > 744,
        )
        .map((rect) => `${rect.name} ${rect.width}×${rect.height}`),
    );
    expect(small, "every cell 44×44 and on screen").toEqual([]);
    expect(
      await bar.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  });

  test("tablet: the stand-ins show one fixed word at every tablet width (O8 a, option b)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1180 });
    await openToolbarTestDoc(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await seedContexts(page);
    await caretIn(page, "heading");
    await expect
      .poll(() => standInWords(page))
      .toEqual({
        Format: "Format",
        Layout: "Layout",
        "Block: Section tools": "Block",
      });
    // WCAG 2.5.3: each name begins with the word on screen, so a spoken
    // "Layout" finds its control.
    const words = Object.entries(await standInWords(page)).map(
      ([name, word]) => [name, String(word)] as const,
    );
    for (const [name, word] of words) {
      expect(name.startsWith(word), `${name} starts with ${word}`).toBe(true);
    }
    await expectRowFits(page, "touch words @900");
    await caretIn(page, "table");
    expect((await standInWords(page))["Block: Table tools"]).toBe("Block");
    await expectRowFits(page, "touch words @900 table");
    // Option b (owner, 2026-11-22): words at every tablet width. Below an
    // 848px window Redo and the list quick-toggle leave the row so they
    // fit in every context; from 848px both are back.
    const redo = row(page).locator('[data-action-id="history.redo"]');
    const listFace = row(page).locator(
      '.st-split[data-list-face] > [data-action-id^="list."]',
    );
    for (const width of [1100, 900, 848, 846, 820, 768]) {
      await page.setViewportSize({ width, height: 1180 });
      const narrow = width < 848;
      for (const context of CONTEXTS) {
        await caretIn(page, context);
        expect(
          Object.values(await standInWords(page)),
          `words @${width} ${context}`,
        ).toContain("Layout");
        await expectRowFits(page, `touch words @${width} ${context}`);
      }
      if (narrow) {
        await expect(redo).toBeHidden();
        await expect(listFace).toBeHidden();
        await expect(
          row(page).getByRole("button", { name: "List" }),
        ).toBeVisible();
      } else {
        await expect(redo).toBeVisible();
        await expect(listFace).toBeVisible();
      }
    }
  });

  for (const width of [768, 820]) {
    test(`tablet @${width}: Redo leads ⋯ while the row hides it, and redoes`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1180 });
      await openToolbarTestDoc(page);
      await seedContexts(page);
      await caretIn(page, "paragraph");
      await page.keyboard.type("!");
      await page.evaluate(() => window.__tiptap_editor?.commands.undo());
      const text = () =>
        page.evaluate(
          () => window.__tiptap_editor?.state.doc.textContent ?? "",
        );
      expect(await text()).not.toContain("!");
      await row(page).getByRole("button", { name: "More formatting" }).tap();
      const menu = page.getByRole("menu", { name: "More formatting" });
      const items = menu.getByRole("menuitem");
      await expect(items.first()).toHaveAccessibleName(/^Redo/);
      await items.first().tap();
      await expect(menu).toBeHidden();
      await expect.poll(text).toContain("!");
    });
  }

  test("tablet: the words are there at first paint; the row never shifts when the menu chunk lands", async ({
    page,
  }) => {
    const held = await holdChunk(page, CHUNK_MARKERS.menus);
    await page.setViewportSize({ width: 900, height: 1180 });
    await openToolbarTestDoc(page);
    await seedContexts(page);
    await caretIn(page, "heading");
    /** Each visible item's right edge, by name. */
    const edges = () =>
      row(page).evaluate((el) =>
        Array.from(el.querySelectorAll<HTMLElement>("[data-toolbar-item]"))
          .filter((item) => item.checkVisibility())
          .map(
            (item) =>
              `${item.getAttribute("aria-label")}@${Math.round(item.getBoundingClientRect().right)}`,
          ),
      );
    // The menu chunk is still held: the words are drawn already.
    expect(await standInWords(page)).toEqual({
      Format: "Format",
      Layout: "Layout",
      "Block: Section tools": "Block",
    });
    const before = await edges();
    held.release();
    await held.restore();
    // The chunk is in once a stand-in's menu opens.
    await row(page).getByRole("button", { name: "Layout" }).click();
    await expect(page.getByRole("menu", { name: "Layout" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await edges()).toEqual(before);
  });

  test("phone: the docked bar replaces the row, 44px cells, Aa on screen", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openToolbarTestDoc(page);
    await expect(page.getByRole("toolbar")).toHaveCount(1);
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toHaveAttribute("data-variant", "docked");
    const entry = bar.getByRole("button", { name: "Text format" });
    await expect(entry).toBeVisible();
    const box = await entry.boundingBox();
    expect(box?.x ?? 0).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);

    const small = await bar.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLElement>("[data-toolbar-item]"))
        .filter((item) => item.checkVisibility())
        .map((item) => ({
          name: item.getAttribute("aria-label") ?? item.textContent ?? "",
          ...item.getBoundingClientRect().toJSON(),
        }))
        .filter((rect) => rect.width < 44 || rect.height < 44)
        .map((rect) => `${rect.name} ${rect.width}×${rect.height}`),
    );
    expect(small, "every phone bar cell is 44×44").toEqual([]);
    expect(
      await bar.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);

    await entry.tap();
    await expect(
      page
        .getByRole("dialog", { name: "Text format" })
        .getByRole("button", { name: "Red text" }),
    ).toBeVisible();
  });
});

test("fine pointer: Redo stays in the row and ⋯ has no Redo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await openToolbarTestDoc(page);
  await expect(
    row(page).locator('[data-action-id="history.redo"]'),
  ).toBeVisible();
  await row(page).getByRole("button", { name: "More formatting" }).click();
  const menu = page.getByRole("menu", { name: "More formatting" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Redo/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("collapsed groups come back through their stand-ins", async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 900 });
  await openToolbarTestDoc(page);
  await seedContexts(page);
  await caretIn(page, "heading");
  const toolbar = row(page);
  for (const name of ["Toggle outline", "Align left", "Underline"]) {
    await expect(
      toolbar.getByRole("button", { name, exact: true }),
    ).toBeHidden();
  }
  await toolbar.getByRole("button", { name: "Layout" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Align center" }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Indent/ })).toBeVisible();
  await page.keyboard.press("Escape");
  // A fine pointer gets no words on the stand-ins (tablet touch only),
  // even with the menu chunk that draws them in.
  expect(await standInWords(page)).toEqual({});

  await toolbar.getByRole("button", { name: "Block: Section tools" }).click();
  await expect(page.getByRole("menuitem", { name: /fold|Fold/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // The table's stand-in: Delete row and Delete column carry a trash icon.
  await caretIn(page, "table");
  await toolbar.getByRole("button", { name: "Block: Table tools" }).click();
  const tableMenu = page.getByRole("menu", { name: "Table tools" });
  for (const name of ["Delete row", "Delete column"]) {
    const item = tableMenu.getByRole("menuitem", { name });
    await expect(item).not.toHaveAttribute("data-inset");
    await expect(item.locator("svg")).toHaveClass(/lucide-trash/);
  }
  await page.keyboard.press("Escape");
  await caretIn(page, "heading");

  await toolbar.getByRole("button", { name: "More formatting" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Appearance" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await toolbar
    .getByRole("button", { name: "Text and highlight colours" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Text colours" }),
  ).toBeVisible();
});
