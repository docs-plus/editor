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
const SWEPT: Record<string, readonly RegExp[]> = {
  ...toolbarSurfaces(),
  // L2b: the list menu (`tiptap-ui`) and the find bar.
  "wide:list-0": [],
  "narrow:list-0": [],
  find: [],
  // L2c. Tab titles are document content: the strings doc's "Doc", and the
  // titles stored in the shared tab list ("Playground", a new tab's
  // "Untitled"), which every visitor shares and so stay as written.
  tabs: [/^(Doc|Playground|Untitled)$/],
  // Outline items are the document's headings.
  outline: [/^(Doc|Part)$/],
};

/**
 * The surfaces `components/smart-toolbar` draws (L2a): the row's menus and
 * popovers at both widths, the palette, the "/" menu and the bubble. Not
 * the list menu (`tiptap-ui`: list-0) nor ⋯ › Page width (its names are
 * `lib/prefs`'s: more-0>0).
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
  const both: Record<string, readonly RegExp[]> = {
    "style-0": [shortcut],
    "style-0>0": [shortcut],
    "insert-0": [alias],
    "insert-0>0": [alias],
    "more-0": [shortcut],
    "more-0>1": [shortcut],
    "more-0>2": [shortcut],
  };
  const wide: Record<string, readonly RegExp[]> = {
    "color-0": [glyph],
    "color-0>0": [glyph],
    "color-0>1": [glyph],
    "color-1": [glyph],
    "color-1>0": [glyph],
    "color-1>1": [glyph],
    "paragraph-0": [shortcut],
  };
  const narrow: Record<string, readonly RegExp[]> = {
    "view-0": [],
    "size-0": [],
    "marks-0": [shortcut],
    "color-2": [glyph],
    "color-2>0": [glyph],
    "color-2>1": [glyph],
    "paragraph-1": [shortcut],
  };
  const prefixed = (
    prefix: string,
    surfaces: Record<string, readonly RegExp[]>,
  ) =>
    Object.fromEntries(
      Object.entries(surfaces).map(([name, allowed]) => [
        `${prefix}:${name}`,
        allowed,
      ]),
    );
  return {
    ...prefixed("wide", { ...both, ...wide }),
    ...prefixed("narrow", { ...both, ...narrow }),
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
