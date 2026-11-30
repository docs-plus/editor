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
const SWEPT: Record<string, readonly RegExp[]> = {};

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
