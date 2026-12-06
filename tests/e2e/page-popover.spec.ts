import { expect, type Page, test } from "@playwright/test";

import {
  expectNoSeriousA11yViolations,
  GECKO_ROLE_CRASH,
} from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";
import { type Look, lookMarker } from "./helpers/look";

/*
 * The page controls (P2.9c-2, preferences design §4.3–§4.7): ⋯ › View ›
 * Page width ▸ and Page…, the Page popover beside ⋯, and the phone's Page
 * sheet from the Aa sheet. Each change applies at once through the
 * `<html>` attributes the page engine (P2.9c-1) maps.
 *
 * Every browser opens in the new look; `open(page, "classic")` seeds the
 * `classic-kept` marker for the previous look (`helpers/look.ts`).
 *
 * `PAGE_UI_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.PAGE_UI_SHOTS_DIR;
const PHONE = { width: 390, height: 844 };

async function open(
  page: Page,
  look: Look,
  { dark = false }: { dark?: boolean } = {},
) {
  await page.addInitScript(
    ({ look, dark }) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("tinydocy-look", look);
      localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
    },
    { look: lookMarker(look), dark },
  );
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  // Next's dev indicator sits over the bar's first cells on phones.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  return editor;
}

const html = (page: Page) => page.locator("html");
const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');
const more = (page: Page) =>
  row(page).getByRole("button", { name: "More formatting" });
const moreMenu = (page: Page) =>
  page.getByRole("menu", { name: "More formatting" });
const popover = (page: Page) => page.getByRole("dialog", { name: "Page" });
const cardWidth = (page: Page) =>
  page
    .locator(".document-editor-content")
    .evaluate((card) => card.getBoundingClientRect().width);

async function openPageWidth(page: Page) {
  await more(page).click();
  await moreMenu(page).getByRole("menuitem", { name: "Page width" }).click();
  return page.getByRole("menu", { name: "Page width" });
}

async function openPopover(page: Page) {
  await more(page).click();
  await moreMenu(page).getByRole("menuitem", { name: "Page…" }).click();
  await expect(popover(page)).toBeVisible();
  await popover(page).evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
  return popover(page);
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

// Design review (P2.9c-2's rest): the styles and the Adjust disclosure,
// light and dark, only with PAGE_UI_SHOTS_DIR (the phone sheet's own
// shots below show the four styles at 390 px).
test.describe("design shots: styles and Adjust", () => {
  for (const dark of [false, true]) {
    const theme = dark ? "dark" : "light";
    test(`popover with Adjust open (${theme})`, async ({ page }) => {
      test.skip(!SHOTS, "set PAGE_UI_SHOTS_DIR=<dir>");
      await open(page, "new", { dark });
      const dialog = await openPopover(page);
      await dialog.getByRole("radio", { name: "Comfortable reading" }).click();
      await dialog
        .getByRole("button", { name: "Adjust font and spacing" })
        .click();
      await shot(page, `popover-adjust-${theme}`);
    });
  }
});

test.describe("⋯ › Page width", () => {
  test("is the first item of View; a pick applies at once and is kept", async ({
    page,
  }) => {
    await open(page, "new");
    await more(page).click();
    const view = moreMenu(page).getByRole("group", { name: "View" });
    await expect(view.getByRole("menuitem").first()).toHaveText("Page width");
    await moreMenu(page).getByRole("menuitem", { name: "Page width" }).click();
    const widths = page.getByRole("menu", { name: "Page width" });
    await expect(widths.getByRole("menuitemradio")).toHaveText([
      "Narrow",
      "Standard",
      "Wide",
      "Full",
    ]);
    await expect(
      widths.getByRole("menuitemradio", { name: "Standard" }),
    ).toBeChecked();
    await shot(page, "more-page-width-light");
    await widths.getByRole("menuitemradio", { name: "Wide" }).click();
    await expect(widths).toBeHidden();
    await expect(html(page)).toHaveAttribute("data-page-width", "wide");
    // 46 em × 16 px + 6 rem of padding.
    expect(await cardWidth(page)).toBe(832);
    // Focus stays on ⋯, as for Appearance.
    await expect(more(page)).toBeFocused();

    await page.reload();
    await new EditorPage(page).waitForSync();
    await expect(html(page)).toHaveAttribute("data-page-width", "wide");
    const again = await openPageWidth(page);
    await expect(
      again.getByRole("menuitemradio", { name: "Wide" }),
    ).toBeChecked();
  });

  test("in classic nothing is checked; the first pick says so, with Undo", async ({
    page,
  }) => {
    await open(page, "classic");
    expect(await cardWidth(page)).toBe(648);
    const widths = await openPageWidth(page);
    for (const item of await widths.getByRole("menuitemradio").all()) {
      await expect(item).not.toBeChecked();
    }
    await widths.getByRole("menuitemradio", { name: "Narrow" }).click();
    await expect(html(page)).toHaveAttribute("data-page-style", "default");
    // 30 em × 16 px + 6 rem.
    expect(await cardWidth(page)).toBe(576);
    const pill = page.locator("[data-status-pill]");
    await expect(pill).toContainText("Pages now use the new look.");
    // The shot shows the pill alone, once ⋯'s menu has finished closing.
    await expect(moreMenu(page)).toBeHidden();
    await shot(page, "classic-left-pill");
    await pill.getByRole("button", { name: "Undo" }).click();
    await expect(html(page)).toHaveAttribute("data-page-style", "classic");
    expect(await cardWidth(page)).toBe(648);
  });
});

test.describe("Page popover", () => {
  test("opens beside ⋯ with focus inside; Esc returns focus to ⋯", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openPopover(page);
    await expect(
      dialog.getByText("For all documents in this browser."),
    ).toBeVisible();
    // Focus starts in the popover, on the chosen style.
    await expect(dialog.getByRole("radio", { name: "Default" })).toBeFocused();
    const box = await dialog.boundingBox();
    const anchor = await more(page).boundingBox();
    expect(box && anchor && box.y).toBeGreaterThan(
      (anchor?.y ?? 0) + (anchor?.height ?? 0),
    );
    await shot(page, "popover-default-light");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(more(page)).toBeFocused();
  });

  test("a click into the text keeps focus there, so typing goes on", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openPopover(page);
    const title = page.locator(".tiptap h1").first();
    await title.click();
    await expect(dialog).toBeHidden();
    // Focus stays in the text: it never jumps back to ⋯.
    await expect(page.locator(".tiptap")).toBeFocused();
    await page.keyboard.type("Kept typing");
    await expect(title).toHaveText("Kept typing");
    await expect(more(page)).not.toBeFocused();
  });

  test("text size, width and spacing by keyboard, applied at once", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openPopover(page);
    const size = dialog.getByRole("group", { name: "Text size" });
    await size.getByRole("button", { name: "Larger text" }).focus();
    await page.keyboard.press("Enter");
    await expect(size.locator("output")).toHaveText("18 px");
    await expect(html(page)).toHaveAttribute("data-text-size", "18");
    // The style shows that a knob differs, with a way back.
    await expect(
      dialog.getByRole("radio", { name: "Default · Custom" }),
    ).toBeChecked();

    const width = dialog.getByRole("radiogroup", { name: "Width" });
    await width.getByRole("radio", { name: "Standard" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(width.getByRole("radio", { name: "Wide" })).toBeChecked();
    await expect(width.getByRole("radio", { name: "Wide" })).toBeFocused();
    await expect(html(page)).toHaveAttribute("data-page-width", "wide");
    await expect(width).toHaveAccessibleDescription(
      "For tables and wide images.",
    );

    // Spacing sits under "Adjust font and spacing" (P2.9c-2).
    await dialog
      .getByRole("button", { name: "Adjust font and spacing" })
      .click();
    const spacing = dialog.getByRole("radiogroup", { name: "Spacing" });
    await spacing.getByRole("radio", { name: "Relaxed" }).click();
    await expect(html(page)).toHaveAttribute("data-spacing", "relaxed");
    const leading = await page
      .locator(".tiptap p")
      .first()
      .evaluate((p) => getComputedStyle(p).lineHeight);
    // 1.8 × 18 px.
    expect(leading).toBe("32.4px");
    await shot(page, "popover-custom-light");

    await dialog.getByRole("button", { name: "Reset to Default" }).click();
    // The reset removes itself; focus lands on its style.
    await expect(dialog.getByRole("radio", { name: "Default" })).toBeFocused();
    await expect(html(page)).not.toHaveAttribute("data-text-size", /.*/);
    await expect(html(page)).not.toHaveAttribute("data-page-width", /.*/);
    await expect(html(page)).not.toHaveAttribute("data-spacing", /.*/);
    await expect(dialog.getByRole("radio", { name: "Default" })).toBeChecked();
  });

  test("a style sets every knob, and a bundled font loads only once chosen", async ({
    page,
  }) => {
    const fonts: string[] = [];
    page.on("request", (request) => {
      if (/\.woff2(\?|$)/.test(request.url())) fonts.push(request.url());
    });
    await open(page, "new");
    const dialog = await openPopover(page);
    // Default (Arial) needs no bundled face.
    expect(
      fonts.filter((url) => /source-serif|atkinson|jetbrains/.test(url)),
    ).toEqual([]);

    await dialog.getByRole("radio", { name: "Comfortable reading" }).click();
    await expect(html(page)).toHaveAttribute("data-page-style", "comfortable");
    await expect(html(page)).toHaveAttribute("data-page-font", "serif");
    await expect(html(page)).toHaveAttribute("data-text-size", "18");
    await expect(html(page)).toHaveAttribute("data-page-width", "narrow");
    await expect(html(page)).toHaveAttribute("data-spacing", "relaxed");
    const paragraph = page.locator(".tiptap p").first();
    // Quotes dropped: Gecko serializes a family name without them unless it
    // needs them ("Source Serif 4 Variable"), Chromium quotes every one.
    await expect
      .poll(() =>
        paragraph.evaluate((p) =>
          getComputedStyle(p).fontFamily.replaceAll('"', ""),
        ),
      )
      .toMatch(
        /^Noto Naskh Arabic Variable, Noto Serif Hebrew Variable, Source Serif 4 Variable/,
      );
    await expect
      .poll(() => fonts.some((url) => /source-serif/.test(url)))
      .toBe(true);

    await dialog.getByRole("radio", { name: "High legibility" }).click();
    await expect(html(page)).toHaveAttribute("data-letters", "wider");
    // WCAG 1.4.12: 0.12 em letters and 0.16 em words at 20 px.
    const spacing = await paragraph.evaluate((p) => {
      const style = getComputedStyle(p);
      return [style.letterSpacing, style.wordSpacing];
    });
    expect(spacing).toEqual(["2.4px", "3.2px"]);
    await shot(page, "popover-legible-light");

    await dialog
      .getByRole("button", { name: "Adjust font and spacing" })
      .click();
    await dialog.getByLabel("Font").selectOption("mono");
    await expect(html(page)).toHaveAttribute("data-page-font", "mono");
    await expect(
      dialog.getByRole("radio", { name: "High legibility · Custom" }),
    ).toBeChecked();
    // The web Settings dialog (W13) is dark here: no "Page settings…".
    await expect(dialog.getByText("Page settings…")).toHaveCount(0);
  });

  /** Each page font's metric-matched fallback faces (`_page-text.scss`). */
  const FALLBACK_FACES = {
    serif: ["Source Serif 4 Fallback", "Source Serif 4 Fallback Times"],
    mono: ["JetBrains Mono Fallback"],
    legible: ["Atkinson Hyperlegible Fallback"],
  } as const;

  for (const font of ["serif", "mono", "legible"] as const) {
    test(`a ${font} page loads with little layout shift (#218 review)`, async ({
      page,
      browserName,
    }) => {
      // Layout-shift entries and CDP's cache switch exist only in Chromium.
      test.skip(browserName !== "chromium", "layout-shift API and CDP");
      await page.addInitScript((chosen) => {
        localStorage.setItem(
          "tinydocy-ui",
          JSON.stringify({
            v: 1,
            slots: {
              page: { last: { style: "default", font: chosen }, recent: [] },
            },
          }),
        );
        // Every layout shift from the first paint on.
        (window as unknown as { __cls: number }).__cls = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as {
            value: number;
            hadRecentInput: boolean;
          }[])
            if (!entry.hadRecentInput)
              (window as unknown as { __cls: number }).__cls += entry.value;
        }).observe({ type: "layout-shift", buffered: true });
      }, font);
      const editor = await open(page, "new");
      // Enough text that a reflow in one paragraph moves the rest.
      await page.locator(".tiptap h1").first().click();
      await page.keyboard.type("Layout shift");
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Enter");
        await page.keyboard.type(
          "The quick brown fox jumps over the lazy dog while the swap happens. ".repeat(
            3,
          ),
        );
      }
      await editor.waitForSync();
      // A fresh download of the face, as a first visit has.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      // A slow network: the fallback paints first, then the face swaps in.
      await page.route(/\.woff2(\?|$)/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        await route.continue();
      });
      await page.reload();
      await new EditorPage(page).waitForSync();
      await expect(html(page)).toHaveAttribute("data-page-font", font);
      await page.waitForTimeout(1_500);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      const cls = await page.evaluate(
        () => (window as unknown as { __cls: number }).__cls,
      );
      // Which metric-matched fallback face this machine has (a `local()`
      // font: Georgia or Times New Roman / Liberation Serif / Tinos for
      // Serif, and so on). The bound holds only where one exists; a machine
      // with none still reports its CLS.
      const loaded = await page.evaluate(
        async (families: string[]) => {
          const faces = [...document.fonts].filter((face) =>
            families.includes(face.family.replace(/^"|"$/g, "")),
          );
          await Promise.allSettled(faces.map((face) => face.load()));
          return faces
            .filter((face) => face.status === "loaded")
            .map((face) => face.family.replace(/^"|"$/g, ""));
        },
        [...FALLBACK_FACES[font]],
      );
      test.info().annotations.push({
        type: "cls",
        description: `${font}: ${cls.toFixed(5)} with ${loaded.join(", ") || "no fallback face"}`,
      });
      if (loaded.length === 0) {
        console.warn(
          `[cls] ${font}: no metric-matched fallback font here; CLS ${cls}`,
        );
        return;
      }
      // Measured with the fallback faces: under 0.0001; without them the
      // serif and legible swaps shift about 0.025.
      expect(cls).toBeLessThan(0.005);
    });
  }

  test("the stepper names its limit and keeps focus there", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openPopover(page);
    const size = dialog.getByRole("group", { name: "Text size" });
    await size.getByRole("button", { name: "Smaller text" }).focus();
    await page.keyboard.press("Enter");
    const smallest = size.getByRole("button", { name: "Smallest text size" });
    await expect(smallest).toBeFocused();
    await expect(smallest).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await expect(size.locator("output")).toHaveText("14 px");
  });

  test("in classic: the previous-look line, 15 px, nothing chosen", async ({
    page,
  }) => {
    await open(page, "classic");
    const dialog = await openPopover(page);
    await expect(dialog).toContainText("You're using the previous look.");
    await expect(
      dialog.getByRole("group", { name: "Text size" }).locator("output"),
    ).toHaveText("15 px");
    for (const radio of await dialog.getByRole("radio").all()) {
      await expect(radio).not.toBeChecked();
    }
    await shot(page, "popover-classic-light");
    await dialog.getByRole("radio", { name: "Default" }).click();
    await expect(html(page)).toHaveAttribute("data-page-style", "default");
    await expect(dialog).not.toContainText("previous look");
    await expect(page.locator("[data-status-pill]")).toContainText(
      "Pages now use the new look.",
    );
  });

  test("Show the outline toggles the docked outline", async ({ page }) => {
    await open(page, "new");
    await expect(
      page.locator(".outline-panel[data-mode='docked']"),
    ).toBeVisible();
    const dialog = await openPopover(page);
    const outline = dialog.getByRole("switch", { name: "Show the outline" });
    await expect(outline).toBeChecked();
    await outline.click();
    await expect(page.locator(".outline-panel")).toHaveCount(0);
    await expect(outline).not.toBeChecked();
    await outline.click();
    await expect(page.locator(".outline-panel")).toBeVisible();
  });

  test("reading mode hides the toolbar; its exit button brings it back", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openPopover(page);
    await dialog.getByRole("switch", { name: "Reading mode" }).click();
    await expect(dialog).toBeHidden();
    await expect(html(page)).toHaveAttribute("data-reading", "");
    await expect(row(page)).toBeHidden();
    await expect(page.locator(".tiptap")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    const exit = page.getByRole("button", { name: "Exit reading mode" });
    await expect(exit).toBeFocused();
    await shot(page, "reading-mode-exit-light");
    await page.keyboard.press("Enter");
    await expect(html(page)).not.toHaveAttribute("data-reading", /.*/);
    await expect(row(page)).toBeVisible();
    await expect(more(page)).toBeFocused();
    await expect(page.locator(".tiptap")).toHaveAttribute(
      "contenteditable",
      "true",
    );
  });

  for (const dark of [false, true]) {
    test(`has no serious axe violations (${dark ? "dark" : "light"})`, async ({
      page,
      browserName,
    }) => {
      // Playwright's Linux Gecko build crashed its content process ("Page
      // crashed") during axe's `runPartial` on the first attempt (nightly
      // 47024202232), then passed on retry. Not a page error (#431): stock
      // Firefox 161 over WebDriver BiDi and Playwright's macOS Gecko run
      // this check clean, 10 of 10 and 20 of 20, with no page or console
      // errors and no child frames.
      test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
      await open(page, "new", { dark });
      await openPopover(page);
      await expectNoSeriousA11yViolations(page, ['[role="dialog"]']);
      if (dark) await shot(page, "popover-default-dark");
    });
  }
});

test.describe("phone: the Page sheet", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  for (const dark of [false, true]) {
    test(`Aa › Page opens the sheet, without Width (${dark ? "dark" : "light"})`, async ({
      page,
      browserName,
    }) => {
      test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
      await open(page, "new", { dark });
      const bar = page.getByRole("toolbar", { name: "Formatting" });
      const aa = bar.getByRole("button", { name: "Text format" });
      await aa.tap();
      const format = page.getByRole("dialog", { name: "Text format" });
      await format.getByRole("button", { name: "Page" }).tap();
      await expect(format).toBeHidden();
      const sheet = page.getByRole("dialog", { name: "Page" });
      await expect(sheet).toBeVisible();
      await sheet.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      // Below 640 px the page fills the width: no Width control.
      await expect(
        sheet.getByRole("radiogroup", { name: "Width" }),
      ).toBeHidden();
      const size = sheet.getByRole("group", { name: "Text size" });
      const larger = size.getByRole("button", { name: "Larger text" });
      // Touch targets are 44 px.
      expect((await larger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await larger.tap();
      await expect(size.locator("output")).toHaveText("18 px");
      await expect(html(page)).toHaveAttribute("data-text-size", "18");
      await shot(page, `phone-sheet-${dark ? "dark" : "light"}`);
      await expectNoSeriousA11yViolations(page, ['[role="dialog"]']);
      await sheet.getByRole("button", { name: "Done" }).tap();
      await expect(sheet).toBeHidden();
      await expect(aa).toBeFocused();
    });
  }

  test("reading mode: the exit button replaces the hidden bar", async ({
    page,
  }) => {
    await open(page, "new");
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await bar.getByRole("button", { name: "Text format" }).tap();
    await page
      .getByRole("dialog", { name: "Text format" })
      .getByRole("button", { name: "Page" })
      .tap();
    const sheet = page.getByRole("dialog", { name: "Page" });
    await sheet.getByRole("switch", { name: "Reading mode" }).tap();
    await expect(sheet).toBeHidden();
    await expect(bar).toBeHidden();
    const exit = page.getByRole("button", { name: "Exit reading mode" });
    await expect(exit).toBeVisible();
    await shot(page, "phone-reading-mode-exit-light");
    await exit.tap();
    await expect(bar).toBeVisible();
    await expect(html(page)).not.toHaveAttribute("data-reading", /.*/);
  });
});
