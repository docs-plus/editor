import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CHIP_COLORS, type ChipColor } from "@/lib/prefs/schema";
import { contrastRatio } from "@/lib/text-style-contrast";
import { HIGHLIGHT_PALETTE } from "@/lib/text-style-tokens";
import {
  oklchToHex,
  readThemeTokens,
  type Theme,
} from "@/tests/helpers/css-tokens";

/**
 * Smart chip colours (search-linking §4.2a C10): the nine contrast pairs
 * for every colour in both themes, read from `lib/links/doc-links.css`.
 */
const CSS = readFileSync(
  join(import.meta.dir, "../../../../lib/links/doc-links.css"),
  "utf8",
);

const TOKENS = ["bg", "fg", "border", "icon", "hover", "active"] as const;
type ChipTokens = Record<(typeof TOKENS)[number], string>;

function block(selector: string): Record<string, string> {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = CSS.slice(start, CSS.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(
    /--doc-chip-([\w-]+):\s*([^;]+);/g,
  )) {
    out[name] = value.trim();
  }
  return out;
}

function chipTokens(color: ChipColor, theme: Theme): ChipTokens {
  const values =
    theme === "light"
      ? block(`[data-chip-color="${color}"]`)
      : block(
          `.dark[data-chip-color="${color}"],\n  .dark [data-chip-color="${color}"]`,
        );
  return Object.fromEntries(
    TOKENS.map((name) => {
      const value = values[name];
      if (!value)
        throw new Error(`--doc-chip-${name} missing for ${color} ${theme}`);
      return [name, oklchToHex(value)];
    }),
  ) as ChipTokens;
}

const theme = (name: Theme, token: string) => {
  const value = readThemeTokens(name)[token];
  if (!value) throw new Error(`--${token} missing`);
  return oklchToHex(value);
};

/** The selection fill over the page (§4.2a, measured). */
const SELECTION: Record<Theme, string> = { light: "#c6dafc", dark: "#203b68" };

const CASES = CHIP_COLORS.flatMap((color) =>
  (["light", "dark"] as const).map((name) => [color, name] as const),
);

describe("chip colour contrast (C10)", () => {
  it("defines all six colours in both themes", () => {
    expect([...CHIP_COLORS]).toEqual([
      "neutral",
      "blue",
      "green",
      "amber",
      "rose",
      "teal",
    ]);
  });

  it.each(CASES)("%s, %s: every pair meets its floor", (color, name) => {
    const chip = chipTokens(color, name);
    const page = [theme(name, "background"), theme(name, "card")];
    // 1. Text on its fills.
    for (const fill of [chip.bg, chip.hover, chip.active]) {
      expect(contrastRatio(chip.fg, fill)).toBeGreaterThanOrEqual(4.5);
    }
    // 2–3. The border on the page and on the chip.
    for (const surface of page) {
      expect(contrastRatio(chip.border, surface)).toBeGreaterThanOrEqual(3);
    }
    expect(contrastRatio(chip.border, chip.bg)).toBeGreaterThanOrEqual(3);
    // 4. The icon on its fills.
    for (const fill of [chip.bg, chip.active]) {
      expect(contrastRatio(chip.icon, fill)).toBeGreaterThanOrEqual(3);
    }
    // 5. The focus ring on the chip.
    expect(
      contrastRatio(theme(name, "focus-ring"), chip.bg),
    ).toBeGreaterThanOrEqual(3);
    // 6. The border next to every highlight.
    for (const highlight of Object.values(HIGHLIGHT_PALETTE)) {
      expect(
        contrastRatio(chip.border, highlight[name]),
      ).toBeGreaterThanOrEqual(3);
    }
    // 7. The open state's strong border.
    expect(
      contrastRatio(theme(name, "foreground"), chip.active),
    ).toBeGreaterThanOrEqual(3);
    // 8. Increased contrast: the text colour as border, on the page and chip.
    for (const surface of [...page, chip.bg]) {
      expect(contrastRatio(chip.fg, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(["light", "dark"] as const)(
    "a selected chip reads on the selection (%s)",
    (name) => {
      // 9. Its text and border, and its icon.
      expect(
        contrastRatio(theme(name, "foreground"), SELECTION[name]),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(theme(name, "muted-foreground"), SELECTION[name]),
      ).toBeGreaterThanOrEqual(3);
    },
  );
});
