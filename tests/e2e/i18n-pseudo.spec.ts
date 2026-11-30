/**
 * Pseudo-locales on the web (languages design §3.12, §8.2), against a dev
 * server with `NEXT_PUBLIC_PSEUDO_LOCALES=1` (`make dev` sets it).
 *
 * - `?lang=en-XA` and `?lang=ar-XB` set `<html lang dir>` and the catalog
 *   before the shell renders; `?lang=en` goes back to English.
 * - The en-XA hard-coded string detector: on every surface the L2 sweep
 *   has finished ({@link SWEPT}), each string is pseudo-localized (inside
 *   ⟦ ⟧), apart from that surface's listed exceptions (user content,
 *   names). Text left in English there is a hard-coded string.
 */
import { expect, type Page, test } from "@playwright/test";

import { captureSurfaces, openStringsDoc } from "./helpers/ui-strings";

/**
 * Surfaces (named as `captureSurfaces` names them) whose text is all in
 * `t()`, each with the strings that rightly stay as they are. The sweep
 * adds a surface when its folder joins `MIGRATED_PATHS`.
 */
const SWEPT: Record<string, readonly RegExp[]> = toolbarSurfaces();

/**
 * The surfaces `components/smart-toolbar` draws (L2a): the row's menus and
 * popovers at both widths, the palette, the "/" menu and the bubble. Not
 * the list menu (`tiptap-ui`: row-8, narrow-row-8) nor ⋯ › Page width (its
 * names are `lib/prefs`'s: row-11-sub-0, narrow-row-11-sub-0).
 */
function toolbarSurfaces(): Record<string, readonly RegExp[]> {
  /**
   * Shortcut hints and key names, as keyboards print them (languages
   * design §3.5): "⌘⇧E", "Ctrl+Shift+E", "⇧Tab", "Tab".
   */
  const shortcut =
    /^(?:[⌘⌥⇧⌃]|(?:Ctrl|Alt|Shift)\+)*(?:\S|Tab|Enter|Space|Backspace)$/;
  /** The "A" that samples a colour or a saved format in its chip. */
  const glyph = /^A$/;
  /** The Insert menu's "/" aliases ("/table"): typed syntax. */
  const alias = /^\/[a-z]+$/;
  const row: Record<string, readonly RegExp[]> = {
    "row-1": [shortcut],
    "row-1-sub-0": [shortcut],
    "row-4": [glyph],
    "row-4-sub-0": [glyph],
    "row-4-sub-1": [glyph],
    "row-5": [glyph],
    "row-5-sub-0": [glyph],
    "row-5-sub-1": [glyph],
    "row-7": [shortcut],
    "row-10": [alias],
    "row-10-sub-0": [alias],
    "row-11": [shortcut],
    "row-11-sub-1": [shortcut],
    "row-11-sub-2": [shortcut],
  };
  const narrow: Record<string, readonly RegExp[]> = {
    "narrow-row-0": [],
    "narrow-row-2": [],
    "narrow-row-3": [shortcut],
    "narrow-row-6": [glyph],
    "narrow-row-6-sub-0": [glyph],
    "narrow-row-6-sub-1": [glyph],
    "narrow-row-9": [shortcut],
  };
  for (const name of [
    "row-1",
    "row-1-sub-0",
    "row-10",
    "row-10-sub-0",
    "row-11",
    "row-11-sub-1",
    "row-11-sub-2",
  ]) {
    narrow[`narrow-${name}`] = row[name];
  }
  return {
    ...row,
    ...narrow,
    palette: [shortcut, glyph],
    slash: [/^esc$/],
    bubble: [],
  };
}

const htmlLangDir = (page: Page) =>
  page.evaluate(() => [
    document.documentElement.lang,
    document.documentElement.dir,
  ]);

test.describe("pseudo-locales", () => {
  test("ar-XB lays the shell out right to left", async ({ page }) => {
    await openStringsDoc(page, "ar-XB");
    expect(await htmlLangDir(page)).toEqual(["ar-XB", "rtl"]);
  });

  test("en-XA stays left to right, and ?lang=en goes back to English", async ({
    page,
  }) => {
    await openStringsDoc(page, "en-XA");
    expect(await htmlLangDir(page)).toEqual(["en-XA", "ltr"]);
    await page.goto("/?lang=en");
    await page.waitForSelector(".tiptap", { state: "visible" });
    expect(await htmlLangDir(page)).toEqual(["en", ""]);
  });

  test("swept surfaces have no hard-coded English in en-XA", async ({
    page,
  }) => {
    test.skip(Object.keys(SWEPT).length === 0, "no surface swept yet");
    test.setTimeout(120_000);
    await openStringsDoc(page, "en-XA");
    const surfaces = await captureSurfaces(page);
    for (const [name, allowed] of Object.entries(SWEPT)) {
      expect(surfaces[name], `surface ${name}`).toBeDefined();
      const english = (surfaces[name] ?? []).filter(
        (row) =>
          !row.includes("⟦") &&
          !allowed.some((pattern) => pattern.test(row.replace(/^[^:]+:/, ""))),
      );
      expect(english, `hard-coded on ${name}`).toEqual([]);
    }
  });
});
