/**
 * PR D2 surfaces: colour popover + split faces (M1–M3), size stepper, the
 * phone "Text format" sheet, outline memory (M6) and the memory kill
 * switch. Row cases run at desktop width, where the row holds the colour
 * pair and the stepper; phones reach them through the sheet
 * (`mobile-bar.spec.ts` covers the bar itself).
 */
import { expect, type Page, test } from "@playwright/test";

import {
  expectNoSeriousA11yViolations,
  NO_FORCED_COLOURS,
  openToolbarTestDoc,
  setTheme,
} from "./helpers/a11y";

/** Wide enough for the T1 row: colour pair and stepper in place. */
const DESKTOP = { width: 1440, height: 900 };
/** A small touch phone: coarse pointer, 360px wide. */
const TOUCH_PHONE = { width: 360, height: 740 };
const SCREENS = ".superpowers/screens-D2";
/** Phone-track evidence (spec §4.7): light, dark and forced colours. */
const PHONE_SCREENS = ".superpowers/screens-r2-phone";
/** The narrowest common phone (iPhone SE / mini class). */
const PHONE_375 = { width: 375, height: 812 };

async function selectNewParagraph(page: Page, text = "colour me") {
  await page.evaluate((value) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    const end = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt(end, {
        type: "paragraph",
        content: [{ type: "text", text: value }],
      })
      .run();
    const to = editor.state.doc.content.size - 1;
    editor
      .chain()
      .focus()
      .setTextSelection({ from: to - value.length, to })
      .run();
  }, text);
}

/** Highlight token on the last paragraph's text, or null. */
const lastHighlight = (page: Page) =>
  page.evaluate(() => {
    const doc = window.__tiptap_editor?.state.doc;
    const mark = doc?.lastChild?.firstChild?.marks.find(
      (m) => m.type.name === "highlight",
    );
    return (mark?.attrs.color as string | undefined) ?? null;
  });

/** Opens a doc at desktop width with a fresh paragraph selected. */
async function openRow(page: Page) {
  await page.setViewportSize(DESKTOP);
  await openToolbarTestDoc(page);
  await selectNewParagraph(page);
}

/**
 * Inside a touch phone context: selects a fresh paragraph and taps Aa,
 * the docked bar's "Text format" sheet (spec §4.7).
 */
async function openPhoneSheet(page: Page) {
  await openToolbarTestDoc(page);
  await selectNewParagraph(page);
  // A selection swaps the bar to its selection cells (PR E); Back keeps
  // the selection and brings Aa back.
  await page
    .getByRole("toolbar", { name: "Selection formatting" })
    .getByRole("button", { name: "Back to all tools" })
    .tap();
  await page
    .getByRole("toolbar")
    .getByRole("button", { name: "Text format" })
    .tap();
  const sheet = page.getByRole("dialog", { name: "Text format" });
  await sheet.getByRole("group", { name: "Text colour" }).waitFor();
  await sheet.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
  return sheet;
}

/**
 * The formatting row. Never any toolbar: a selected paragraph also shows
 * the selection bubble's own row, which a slow runner can draw before the
 * click, and both have More text colours.
 */
const toolbar = (page: Page) =>
  page.getByRole("toolbar", { name: "Formatting", exact: true });

/** Every visible control in `scope` with its box, for the 44px rule. */
const smallTargets = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) =>
    els
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => {
        const box = el.getBoundingClientRect();
        return {
          name: el.getAttribute("aria-label") ?? el.textContent ?? "",
          width: Math.round(box.width),
          height: Math.round(box.height),
        };
      })
      .filter((box) => box.width < 44 || box.height < 44),
  );

test("the row reaches text colour, highlight and size", async ({ page }) => {
  await openRow(page);
  await expect(
    toolbar(page).getByRole("button", { name: /^Apply text colour: / }),
  ).toBeVisible();
  await expect(
    toolbar(page).getByRole("button", { name: /^Apply highlight: / }),
  ).toBeVisible();
  await expect(
    toolbar(page).getByRole("spinbutton", { name: "Font size" }),
  ).toBeVisible();
});

test("highlight popover applies a token, remembers it and lists it as recent", async ({
  page,
}) => {
  await openRow(page);
  await toolbar(page)
    .getByRole("button", { name: "More highlight colours" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Highlight colours" });
  // Named radio rows in a menu (spec §7.3, O2), no radiogroup.
  await expect(dialog.getByRole("radiogroup")).toHaveCount(0);
  await expect(dialog.getByRole("menu", { name: "Colours" })).toBeVisible();
  const blue = dialog.getByRole("menuitemradio", { name: "Blue highlight" });
  await expect(blue).toHaveAttribute("aria-checked", "false");
  await expect(blue).not.toHaveAttribute("aria-disabled", "true");
  await expect(blue).toContainText("Blue");
  // PR C registers the text colour mark, so its rows are live here.
  const red = dialog
    .getByRole("group", { name: "Text" })
    .getByRole("menuitemradio", { name: "Red text" });
  await expect(red).not.toHaveAttribute("aria-disabled", "true");
  // Arrow keys move focus only: nothing is applied.
  await expect(
    dialog.getByRole("menuitemradio", { name: "No highlight" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    dialog.getByRole("menuitemradio", { name: "Yellow highlight" }),
  ).toBeFocused();
  expect(await lastHighlight(page)).toBeNull();
  // A pick applies and closes the menu, focus back in the editor with the
  // selection (spec §7.10; the grid kept it open, O4).
  await blue.click();
  await expect(dialog).toBeHidden();
  expect(await lastHighlight(page)).toBe("blue");
  await expect(page.locator(".tiptap")).toBeFocused();

  // M2: the face now names and reapplies blue.
  const face = toolbar(page).getByRole("button", {
    name: "Apply highlight: Blue",
  });
  await expect(face).toBeVisible();
  await page.evaluate(() => window.__tiptap_editor?.commands.unsetHighlight());
  expect(await lastHighlight(page)).toBeNull();
  await face.click();
  expect(await lastHighlight(page)).toBe("blue");

  // M3: Recent shows it on the next open; the memory survives a reload.
  await toolbar(page)
    .getByRole("button", { name: "More highlight colours" })
    .click();
  const recent = dialog.getByRole("group", { name: "Recent" });
  await expect(
    recent.getByRole("menuitem", { name: "Blue highlight" }),
  ).toBeVisible();
  await expect(
    dialog
      .getByRole("group", { name: "Highlight" })
      .getByRole("menuitemradio", { name: "Blue highlight" }),
  ).toHaveAttribute("aria-checked", "true");
  await expectNoSeriousA11yViolations(page, [
    '[role="dialog"][aria-label="Highlight colours"]',
  ]);
  await page.keyboard.press("Escape");

  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("tinydocy-choices") ?? "null"),
  );
  expect(stored).toMatchObject({
    v: 1,
    slots: {
      highlight: { last: "blue" },
      recentColors: { recent: [{ kind: "highlight", token: "blue" }] },
    },
  });
});

test("named rows: the rest of the colours wait under More, named", async ({
  page,
}) => {
  await openRow(page);
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Text colours" });
  const text = dialog.getByRole("group", { name: "Text" });
  // Visible names; the accessible names add "text" ("Red text").
  await expect(text.locator(".st-color-named .st-color-item-label")).toHaveText(
    ["Default", "Red", "Orange", "Green", "Blue", "Purple"],
  );
  await expect(
    dialog.getByRole("menuitemradio", { name: "Teal text" }),
  ).toHaveCount(0);
  const moreRow = text.getByRole("menuitem", { name: "More colours" });
  await moreRow.click();
  const more = page.getByRole("menu", { name: "More colours" });
  const teal = more.getByRole("menuitemradio", { name: "Teal text" });
  await expect(teal.locator(".st-color-item-label")).toHaveText("Teal");
  await teal.click();
  // A pick closes every menu (spec §7.10).
  await expect(more).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__tiptap_editor?.state.doc.lastChild?.firstChild?.marks.find(
            (m) => m.type.name === "textColor",
          )?.attrs.color ?? null,
      ),
    )
    .toBe("teal");
  // Reopened: Default is no longer checked; the More row carries the ✓,
  // and the roving stop starts on it.
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  await expect(
    text.getByRole("menuitemradio", { name: "Default text" }),
  ).toHaveAttribute("aria-checked", "false");
  await expect(moreRow.locator(".st-color-check")).toBeVisible();
  await expect(moreRow).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(teal).toBeFocused();
  await expect(teal).toHaveAttribute("aria-checked", "true");
});

test("named rows: Up/Down wrap and a letter jumps to the next row with it", async ({
  page,
}) => {
  await openRow(page);
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  const focused = page.locator(":focus");
  await expect(focused).toHaveAccessibleName("Default text");
  // No Recent yet: ↑ from the top wraps to More.
  await page.keyboard.press("ArrowUp");
  await expect(focused).toHaveAccessibleName("More colours");
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveAccessibleName("Default text");
  await page.keyboard.press("g");
  await expect(focused).toHaveAccessibleName("Green text");
  // The next G is in Highlight; then it wraps back to Text.
  await page.keyboard.press("g");
  await expect(focused).toHaveAccessibleName("Green highlight");
  await page.keyboard.press("g");
  await expect(focused).toHaveAccessibleName("Green text");
  expect(await lastHighlight(page)).toBeNull();
});

test("named rows: Enter picks, closes and announces it; Undo on the pill takes it back", async ({
  page,
}) => {
  await openRow(page);
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Text colours" });
  await expect(page.locator(":focus")).toHaveAccessibleName("Default text");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".tiptap")).toBeFocused();
  const colour = () =>
    page.evaluate(
      () =>
        window.__tiptap_editor?.state.doc.lastChild?.firstChild?.marks.find(
          (m) => m.type.name === "textColor",
        )?.attrs.color ?? null,
    );
  await expect.poll(colour).toBe("red");
  // The selection is kept: the next key styles the same words.
  expect(
    await page.evaluate(() => window.__tiptap_editor?.state.selection.empty),
  ).toBe(false);
  // Polite live region and pill (§14, WCAG 4.1.3).
  await expect(page.locator('body > div[role="status"]')).toHaveText(
    "Red text",
  );
  const pill = page.locator('[data-status-pill="desktop"]');
  await expect(pill).toContainText("Red text");
  await pill.getByRole("button", { name: "Undo: Red text" }).click();
  await expect.poll(colour).toBeNull();
});

test("named rows: ←/→ cross columns, → opens More and ← or Esc closes it", async ({
  page,
}) => {
  await openRow(page);
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Text colours" });
  const focused = page.locator(":focus");
  await expect(focused).toHaveAccessibleName("Default text");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveAccessibleName("Orange text");
  await page.keyboard.press("ArrowRight");
  await expect(focused).toHaveAccessibleName("Green highlight");
  await page.keyboard.press("ArrowLeft");
  await expect(focused).toHaveAccessibleName("Orange text");
  await page.keyboard.press("End");
  await expect(focused).toHaveAccessibleName("More colours");
  await page.keyboard.press("ArrowRight");
  const more = page.getByRole("menu", { name: "More colours" });
  await expect(more).toBeVisible();
  await expect(focused).toHaveAccessibleName("Gray text");
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveAccessibleName("Brown text");
  await page.keyboard.press("ArrowLeft");
  await expect(more).toBeHidden();
  await expect(focused).toHaveAccessibleName("More colours");
  // Esc closes only the submenu; the colour menu stays.
  await page.keyboard.press("ArrowRight");
  await expect(more).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(focused).toHaveAccessibleName("More colours");
  // Nothing was applied by moving.
  expect(await lastHighlight(page)).toBeNull();
});

test("named rows: ←/→ follow the visual order in RTL", async ({ page }) => {
  await openRow(page);
  await page.evaluate(() =>
    document.documentElement.setAttribute("dir", "rtl"),
  );
  await toolbar(page)
    .getByRole("button", { name: "More text colours" })
    .click();
  const focused = page.locator(":focus");
  await expect(focused).toHaveAccessibleName("Default text");
  // Text sits on the right in RTL: ← crosses to Highlight.
  await page.keyboard.press("ArrowLeft");
  await expect(focused).toHaveAccessibleName("No highlight");
  await page.keyboard.press("ArrowRight");
  await expect(focused).toHaveAccessibleName("Default text");
  // ← (the inline end) opens More, on the left; → closes it.
  await page.keyboard.press("End");
  const moreRow = page.getByRole("menuitem", { name: "More colours" });
  await expect(moreRow).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  const more = page.getByRole("menu", { name: "More colours" });
  await expect(more).toBeVisible();
  await expect(focused).toHaveAccessibleName("Gray text");
  await more.evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished)),
  );
  const [row, sub] = await Promise.all([
    moreRow.boundingBox(),
    more.boundingBox(),
  ]);
  expect(sub && row && sub.x + sub.width <= row.x + 1).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(more).toBeHidden();
  await expect(moreRow).toBeFocused();
});

test("size stepper is a named spinbutton, disabled with a reason in headings", async ({
  page,
}) => {
  await openRow(page);
  const spin = toolbar(page).getByRole("spinbutton", { name: "Font size" });
  await expect(spin).toHaveAttribute("aria-valuetext", /pixels|Mixed/);
  await page.evaluate(() =>
    window.__tiptap_editor?.chain().focus().setTextSelection(1).run(),
  );
  await expect(spin).toHaveAttribute("aria-disabled", "true");
  const reasonId = await spin.getAttribute("aria-describedby");
  expect(reasonId).toBeTruthy();
  await expect(page.locator(`[id="${reasonId}"]`)).toHaveText(
    "Headings scale automatically.",
  );
});

test("size spinbutton keeps Home, End and Enter from the toolbar", async ({
  page,
}) => {
  await openRow(page);
  const spin = toolbar(page).getByRole("spinbutton", { name: "Font size" });
  const decrease = toolbar(page).getByRole("button", {
    name: "Decrease font size",
  });
  // Rove left to − so the toolbar's roving index points at it…
  await spin.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(decrease).toBeFocused();
  // …then click into the spinbutton: Enter must not click −.
  await spin.click({ force: true });
  await expect(spin).toBeFocused();
  const before = await spin.getAttribute("aria-valuetext");
  await page.keyboard.press("Enter");
  await expect(spin).toBeFocused();
  await expect(spin).toHaveAttribute("aria-valuetext", before ?? "");
  for (const key of ["Home", "End", "ArrowUp", "ArrowDown"]) {
    await page.keyboard.press(key);
    await expect(spin, `${key} keeps focus`).toBeFocused();
  }
  // ←/→ still rove.
  await page.keyboard.press("ArrowRight");
  await expect(
    toolbar(page).getByRole("button", { name: "Increase font size" }),
  ).toBeFocused();
});

test("colour chips keep their colours in forced colours", async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== "chromium", NO_FORCED_COLOURS);
  await page.emulateMedia({ forcedColors: "active" });
  await openRow(page);
  const more = toolbar(page).getByRole("button", {
    name: "More highlight colours",
  });
  await more.click();
  const dialog = page.getByRole("dialog", { name: "Highlight colours" });
  await dialog.getByRole("menuitemradio", { name: "Blue highlight" }).click();
  // A pick closes the menu: reopen it to see the checked row.
  await expect(dialog).toBeHidden();
  await more.click();
  const highlights = dialog.getByRole("group", { name: "Highlight" });
  const blue = highlights.getByRole("menuitemradio", {
    name: "Blue highlight",
  });
  await expect(blue).toHaveAttribute("aria-checked", "true");
  const styles = await highlights.locator(".st-color-chip").evaluateAll((els) =>
    els.map((el) => {
      const cs = getComputedStyle(el);
      return {
        token: el.closest("[data-token]")?.getAttribute("data-token"),
        adjust: cs.forcedColorAdjust,
        bg: cs.backgroundColor,
      };
    }),
  );
  for (const style of styles) expect(style.adjust).toBe("none");
  // Each highlight chip shows its own colour.
  const colours = new Set(
    styles.filter((style) => style.token !== "none").map((style) => style.bg),
  );
  expect(colours.size).toBe(styles.length - 1);
  // Checked is the ✓ glyph, which forced colours keep.
  await expect(blue.locator(".st-color-check")).toBeVisible();
  const face = await toolbar(page)
    .locator(".st-face-bar--highlight")
    .evaluate((el) => getComputedStyle(el).forcedColorAdjust);
  expect(face).toBe("none");
  await page.mouse.move(0, DESKTOP.height - 1);
  await testInfo.attach("colour-popover-forced-colors", {
    body: await dialog.screenshot(),
    contentType: "image/png",
  });
  await dialog.screenshot({
    path: `${SCREENS}/row-colour-popover-forced.png`,
  });
});

test("tampered memory falls back to defaults without errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      "tinydocy-choices",
      JSON.stringify({
        v: 1,
        slots: {
          highlight: { last: "url(javascript:alert(1))" },
          recentColors: { recent: [{ kind: "highlight", token: "<img>" }, 7] },
          __proto__: { polluted: true },
        },
      }),
    );
  });
  await openRow(page);
  await expect(
    toolbar(page).getByRole("button", { name: "Apply highlight: Yellow" }),
  ).toBeVisible();
  await toolbar(page)
    .getByRole("button", { name: "More highlight colours" })
    .click();
  await expect(
    page.getByRole("dialog").getByRole("group", { name: "Recent" }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("outline open state survives a reload (M6) and Forget keeps it", async ({
  page,
}) => {
  await openToolbarTestDoc(page);
  const outline = page.locator(".toc-sidebar");
  await expect(outline).toBeVisible();
  await page.getByRole("button", { name: "Toggle outline" }).click();
  await expect(outline).toBeHidden();
  await page.evaluate(() => localStorage.removeItem("tinydocy-choices"));
  await page.reload();
  await page.locator('[data-server-synced="true"]').waitFor();
  await expect(outline).toBeHidden();
  await page.getByRole("button", { name: "Toggle outline" }).click();
  await expect(outline).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  test(`screenshots of the row colour popover (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openRow(page);
    await toolbar(page)
      .getByRole("button", { name: "More highlight colours" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Highlight colours" });
    await expect(
      dialog.getByRole("menuitemradio", { name: "Red text" }),
    ).toBeVisible();
    await page.mouse.move(0, DESKTOP.height - 1);
    await dialog.evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      ),
    );
    await page.screenshot({
      path: `${SCREENS}/row-colour-popover-${theme}.png`,
    });
    // The floating popover must not clip the 2px focus outline.
    const focused = dialog.locator("button:focus-visible");
    if ((await focused.count()) > 0) {
      const clipped = await focused.evaluate((el) => {
        const popup = el.closest('[role="dialog"]') as HTMLElement;
        const a = el.getBoundingClientRect();
        const b = popup.getBoundingClientRect();
        return a.left - 4 < b.left || a.right + 4 > b.right;
      });
      expect(clipped).toBe(false);
    }
    await page.keyboard.press("Escape");
  });
}

test.describe("on a touch tablet (coarse pointer, 1024px)", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1024, height: 768 },
  });

  test("no tooltips and no shortcut glyphs, as on phones (design pass §6)", async ({
    page,
  }) => {
    await openToolbarTestDoc(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const row = page.getByRole("toolbar", { name: "Formatting", exact: true });
    await expect(row).toBeVisible();
    // A focus tooltip opens (Base UI marks its trigger) but never shows.
    await page.keyboard.press("Alt+F10");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(":focus")).toHaveAttribute("data-popup-open", "");
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(1);
    await expect(
      page.locator('[data-slot="tooltip-content"]:visible'),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    // A menu whose items have shortcuts shows none of the glyphs.
    await row.getByRole("button", { name: "More formatting" }).tap();
    const menu = page.getByRole("menu").first();
    await expect(menu).toBeVisible();
    await expect(
      menu.locator('[data-slot="dropdown-menu-shortcut"]').first(),
    ).toBeAttached();
    await expect(
      menu.locator('[data-slot="dropdown-menu-shortcut"]:visible'),
    ).toHaveCount(0);
  });
});

test.describe("on a touch phone (coarse pointer, 360px)", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: TOUCH_PHONE });

  test("the sheet's colours fit with 44×44 swatches in lines of six", async ({
    page,
  }) => {
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const sheet = await openPhoneSheet(page);
    expect(
      await smallTargets(
        page,
        '[data-format-sheet] button, [data-format-sheet] [role="spinbutton"]',
      ),
    ).toEqual([]);
    const box = await sheet.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(TOUCH_PHONE.width);
    }
    expect(
      await sheet.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${SCREENS}/touch-phone-sheet.png` });

    // ↑/↓ follow the visual lines of six swatches.
    const highlights = sheet.getByRole("group", { name: "Highlight" });
    const none = highlights.getByRole("button", { name: "No highlight" });
    await none.focus();
    await page.keyboard.press("ArrowDown");
    await expect(highlights.locator('[data-col="6"]')).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(none).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(
      sheet
        .getByRole("group", { name: "Text colour" })
        .locator('[data-col="6"]'),
    ).toBeFocused();
  });
});

/**
 * v1 phone minimum (contract §1.3, D2 KEEP), moved from the old panel to
 * the docked bar's "Text format" sheet: at 375px on touch, text colour,
 * highlight and size apply with 44×44 targets in light, dark and forced
 * colours, and the stepper shows the applied size.
 */
test.describe("on a 375px touch phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE_375 });

  /** Mark attribute on the last paragraph's text, or null. */
  const lastMark = (page: Page, mark: string, attr: string) =>
    page.evaluate(
      ([name, key]) => {
        const doc = window.__tiptap_editor?.state.doc;
        const found = doc?.lastChild?.firstChild?.marks.find(
          (m) => m.type.name === name,
        );
        return (found?.attrs[key] as string | undefined) ?? null;
      },
      [mark, attr] as const,
    );

  for (const mode of ["light", "dark", "forced"] as const) {
    test(`colour and size apply from the sheet with 44×44 targets (${mode})`, async ({
      page,
      browserName,
    }) => {
      test.skip(
        mode === "forced" && browserName !== "chromium",
        NO_FORCED_COLOURS,
      );
      if (mode === "forced")
        await page.emulateMedia({ forcedColors: "active" });
      else await setTheme(page, mode);
      const sheet = await openPhoneSheet(page);

      expect(
        await smallTargets(
          page,
          '[data-format-sheet] button, [data-format-sheet] [role="spinbutton"], [role="toolbar"] button',
        ),
      ).toEqual([]);
      expect(
        await sheet.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      await expectNoSeriousA11yViolations(page, [
        '[role="toolbar"]',
        "[data-format-sheet]",
      ]);

      await sheet.getByRole("button", { name: "Red text" }).tap();
      await sheet.getByRole("button", { name: "Yellow highlight" }).tap();
      await sheet.getByRole("button", { name: "Increase font size" }).tap();
      await expect.poll(() => lastMark(page, "textColor", "color")).toBe("red");
      await expect.poll(() => lastHighlight(page)).toBe("yellow");
      await expect.poll(() => lastMark(page, "fontSize", "size")).toBe("lg");
      // What is on screen and exposed to assistive tech follows the mark
      // (WCAG 4.1.2); this also waits out the toolbar settle delay.
      const stepper = sheet.getByRole("spinbutton", { name: "Font size" });
      await expect(stepper).toHaveAttribute("aria-valuetext", /^Large/);
      await expect(stepper).toHaveText("L");
      await expect(
        sheet
          .getByRole("group", { name: "Highlight" })
          .getByRole("button", { name: "Yellow highlight" }),
      ).toHaveAttribute("aria-pressed", "true");

      await page.screenshot({
        path: `${PHONE_SCREENS}/sheet-375-${mode}.png`,
      });
    });
  }

  test("the sheet keeps the grid, names the current value and pills each pick with Undo", async ({
    page,
  }) => {
    const sheet = await openPhoneSheet(page);
    // The grid of named swatches, never the desktop rows.
    await expect(sheet.getByRole("menuitemradio")).toHaveCount(0);
    const teal = sheet
      .getByRole("group", { name: "Text colour" })
      .getByRole("button", { name: "Teal text" });
    await expect(teal).toHaveAttribute("aria-pressed", "false");
    const caption = sheet.locator(".st-color-caption");
    await expect(caption).toHaveText("Current: Default text, No highlight");
    await teal.tap();
    await expect.poll(() => lastMark(page, "textColor", "color")).toBe("teal");
    await expect(caption).toHaveText("Current: Teal text, No highlight");
    const pill = page.locator("[data-status-pill]");
    await expect(pill).toContainText("Teal text");
    await pill.getByRole("button", { name: "Undo" }).tap();
    await expect.poll(() => lastMark(page, "textColor", "color")).toBeNull();
  });
});
