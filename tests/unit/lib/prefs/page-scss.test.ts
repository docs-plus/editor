import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import * as sass from "sass";

import {
  CARD_PADDING_REM,
  OUTLINE_DOCK_EXTRA_PX,
  PAGE_MEASURES,
  type PageWidth,
  TEXT_SIZES,
} from "@/lib/prefs/schema";

/*
 * `styles/_page.scss` repeats the schema's text sizes (`$text-sizes`) and
 * measures for the skeleton's outline column, which shows only where the
 * live outline docks (preferences design §5.9). This pins the compiled
 * rules to the schema: one per size and docking width, each hiding the
 * column below the card plus 302 px.
 */

const ROOT = join(import.meta.dir, "../../../..");
const css = sass.compile(join(ROOT, "styles/_page.scss")).css;

const RULE =
  /@media \(max-width: calc\(([\d.]+)em \+ ([\d.]+)px\)\) \{\s*([^{]+?)\s*\{\s*display: none;/g;

interface SkeletonRule {
  size: number;
  width: PageWidth;
  cardEm: number;
  extraPx: number;
}

function skeletonRules(): SkeletonRule[] {
  return [...css.matchAll(RULE)]
    .filter(([, , , selector]) => selector.endsWith(".skeleton-toc"))
    .map(([, em, px, selector]) => {
      const size = selector.match(/\[data-text-size="?(\d+)"?\]/);
      const width = selector.match(/\[data-page-width="?(\w+)"?\]/);
      // No attribute: the Default style's 16 px and Standard.
      if (!size) expect(selector).toContain(":not([data-text-size])");
      if (!width) expect(selector).toContain(":not([data-page-width])");
      // Sass drops the quotes around a plain identifier.
      expect(selector).toContain(":not([data-page-style=classic])");
      return {
        size: size ? Number(size[1]) : 16,
        width: (width?.[1] ?? "standard") as PageWidth,
        cardEm: Number(em),
        extraPx: Number(px),
      };
    });
}

describe("_page.scss skeleton outline column", () => {
  const rules = skeletonRules();
  const docking = (Object.keys(PAGE_MEASURES) as PageWidth[]).filter(
    (width) => PAGE_MEASURES[width] !== null,
  );

  it("has one rule per schema text size and docking width", () => {
    const combos = rules.map(({ size, width }) => `${size}/${width}`).sort();
    const expected = TEXT_SIZES.flatMap((size) =>
      docking.map((width) => `${size}/${width}`),
    ).sort();
    expect(combos).toEqual(expected);
  });

  it("hides the column below the card plus the outline (the schema's threshold)", () => {
    for (const { size, width, cardEm, extraPx } of rules) {
      const measure = PAGE_MEASURES[width] as number;
      expect(cardEm).toBeCloseTo((measure * size) / 16 + CARD_PADDING_REM, 6);
      expect(extraPx).toBeCloseTo(OUTLINE_DOCK_EXTRA_PX - 0.02, 6);
    }
  });

  it("never shows the column at Full, which never docks", () => {
    expect(css).toMatch(
      /:root\[data-page-width=full\]:not\(\[data-page-style=classic\]\) \.skeleton-toc \{\s*display: none;/,
    );
  });
});
