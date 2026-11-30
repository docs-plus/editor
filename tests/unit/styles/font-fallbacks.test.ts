/**
 * #218 review: the bundled page fonts' fallback faces carry metric
 * overrides that keep the swap small. They are `next/font`'s formula over
 * the Capsize metrics Next ships; this recomputes them, so an edit to
 * either side can't drift silently.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { compileString } from "sass";

type Metrics = {
  ascent: number;
  descent: number;
  lineGap: number;
  unitsPerEm: number;
  subsets: { latin: { xWidthAvg: number } };
};

const ROOT = join(import.meta.dir, "../../..");
const capsize: Record<string, Metrics> = JSON.parse(
  readFileSync(
    join(ROOT, "node_modules/next/dist/server/capsize-font-metrics.json"),
    "utf8",
  ),
);
const scss = readFileSync(join(ROOT, "styles/_page-text.scss"), "utf8");

const percent = (value: number) => `${Number((value * 100).toFixed(2))}%`;

/** `next/font`'s `getFallbackFontOverrideMetrics`. */
function overrides(font: string, fallback: string) {
  const f = capsize[font];
  const b = capsize[fallback];
  const size =
    f.subsets.latin.xWidthAvg /
    f.unitsPerEm /
    (b.subsets.latin.xWidthAvg / b.unitsPerEm);
  return {
    "size-adjust": percent(size),
    "ascent-override": percent(f.ascent / f.unitsPerEm / size),
    "descent-override": percent(Math.abs(f.descent) / f.unitsPerEm / size),
    "line-gap-override": percent(f.lineGap / f.unitsPerEm / size),
  };
}

function face(family: string): Record<string, string> {
  const block = new RegExp(
    `@font-face \\{\\s*font-family: "${family}";([^}]*)\\}`,
  ).exec(scss);
  if (!block) throw new Error(`no @font-face for ${family}`);
  return Object.fromEntries(
    [...block[1].matchAll(/([a-z-]+):\s*([^;]+);/g)].map(([, key, value]) => [
      key,
      value.replace(/\s+/g, " ").trim(),
    ]),
  );
}

describe("page font fallbacks", () => {
  // Each face's local() fonts, and the Capsize families whose metrics it
  // is computed from: a face lists only fonts with the same metrics
  // (Liberation and Croscore are metric-compatible with the Microsoft
  // fonts, so the overrides hold on Linux too: #222 CI).
  test.each([
    ["Source Serif 4 Fallback", "sourceSerif4", ["georgia"], ["Georgia"]],
    [
      "Source Serif 4 Fallback Times",
      "sourceSerif4",
      ["timesNewRoman", "tinos"],
      [
        "Times New Roman",
        "TimesNewRomanPSMT",
        "Liberation Serif",
        "LiberationSerif",
        "Tinos",
        "Tinos-Regular",
      ],
    ],
    [
      "JetBrains Mono Fallback",
      "jetBrainsMono",
      ["courierNew", "cousine"],
      [
        "Courier New",
        "CourierNewPSMT",
        "Liberation Mono",
        "LiberationMono",
        "Cousine",
        "Cousine-Regular",
      ],
    ],
    // Capsize has Atkinson Hyperlegible, the Next family's predecessor with
    // the same vertical metrics and near-identical widths.
    [
      "Atkinson Hyperlegible Fallback",
      "atkinsonHyperlegible",
      ["arial", "arimo"],
      [
        "Arial",
        "ArialMT",
        "Liberation Sans",
        "LiberationSans",
        "Arimo",
        "Arimo-Regular",
      ],
    ],
  ] as const)("%s matches its metrics", (family, font, fallbacks, locals) => {
    const declared = face(family);
    const names = [...declared.src.matchAll(/local\("([^"]+)"\)/g)].map(
      ([, name]) => name,
    );
    expect(names).toEqual([...locals]);
    for (const fallback of fallbacks)
      for (const [key, value] of Object.entries(overrides(font, fallback)))
        expect(declared[key]).toBe(value);
  });

  test("each page font lists its fallback face right after it", () => {
    for (const [font, fallback] of [
      ["Source Serif 4 Fallback", "Source Serif 4 Fallback Times"],
      ["Source Serif 4 Variable", "Source Serif 4 Fallback"],
      ["JetBrains Mono Variable", "JetBrains Mono Fallback"],
      ["Atkinson Hyperlegible Next Variable", "Atkinson Hyperlegible Fallback"],
    ])
      expect(scss.replace(/\s+/g, " ")).toContain(`"${font}", "${fallback}"`);
  });
});

/**
 * The Arabic-script and Hebrew faces (preferences design §5.13 "Script
 * fallbacks", languages design §5.2): only their script's subset file,
 * their script's range, a baseline matched to the page font, and first in
 * every new style's stack.
 */
describe("page script fallbacks", () => {
  const scripts = readFileSync(
    join(ROOT, "styles/_page-script-fonts.scss"),
    "utf8",
  );
  const ARABIC =
    "U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF";
  const HEBREW = "U+0590-05FF, U+FB1D-FB4F";

  function scriptFace(family: string) {
    const block = new RegExp(
      `@font-face \\{\\s*font-family: "${family}";([^}]*)\\}`,
    ).exec(scripts);
    if (!block) throw new Error(`no @font-face for ${family}`);
    return Object.fromEntries(
      [...block[1].matchAll(/([a-z-]+):\s*([^;]+);/g)].map(([, k, v]) => [
        k,
        v.replace(/\s+/g, " ").trim(),
      ]),
    );
  }

  const metric = (name: string) => {
    const m = capsize[name];
    return [m.ascent / m.unitsPerEm, Math.abs(m.descent) / m.unitsPerEm];
  };

  test.each([
    ["Vazirmatn Variable", "vazirmatn", "arabic", "arial"],
    ["Noto Naskh Arabic Variable", "notoNaskhArabic", "arabic", "sourceSerif4"],
    ["Noto Sans Hebrew Variable", "notoSansHebrew", "hebrew", "arial"],
    ["Noto Serif Hebrew Variable", "notoSerifHebrew", "hebrew", "sourceSerif4"],
  ] as const)(
    "%s: one subset, its range, a matched baseline",
    (family, font, subset, page) => {
      const declared = scriptFace(family);
      const file = /url\("\.\.\/(node_modules\/[^"]+)"\)/.exec(
        declared.src,
      )?.[1];
      expect(file).toMatch(new RegExp(`-${subset}-wght-normal\\.woff2$`));
      expect(existsSync(join(ROOT, file ?? ""))).toBe(true);
      expect(declared["unicode-range"]).toBe(
        subset === "arabic" ? "$arabic" : "$hebrew",
      );
      // Its own height (ascent + descent), the page font's baseline (ascent
      // − descent).
      const [a, d] = metric(font);
      const [pa, pd] = metric(page);
      expect(declared["ascent-override"]).toBe(
        percent((a + d + (pa - pd)) / 2),
      );
      expect(declared["descent-override"]).toBe(
        percent((a + d - (pa - pd)) / 2),
      );
      expect(declared["line-gap-override"]).toBe("0%");
    },
  );

  test("the ranges are §5.13's", () => {
    expect(scripts.replace(/\s+/g, " ")).toContain(`$arabic: ${ARABIC};`);
    expect(scripts.replace(/\s+/g, " ")).toContain(`$hebrew: ${HEBREW};`);
  });

  test("they lead every new style's stack, and classic keeps its own", () => {
    const css = compileString(scss, {
      loadPaths: [join(ROOT, "styles")],
    }).css.replace(/\s+/g, " ");
    const stack = (selector: string) =>
      new RegExp(
        `${selector.replace(/[[\]]/g, "\\$&")} \\{ --page-font: ([^;]+);`,
      ).exec(css)?.[1];
    const SANS = '"Vazirmatn Variable", "Noto Sans Hebrew Variable", ';
    const SERIF =
      '"Noto Naskh Arabic Variable", "Noto Serif Hebrew Variable", ';
    expect(stack(":root")).toStartWith(`${SANS}Arial,`);
    expect(stack(":root[data-page-font=serif]")).toStartWith(
      `${SERIF}"Source Serif 4 Variable",`,
    );
    expect(stack(":root[data-page-font=mono]")).toStartWith(
      `${SANS}"JetBrains Mono Variable",`,
    );
    expect(stack(":root[data-page-font=legible]")).toStartWith(
      `${SANS}"Atkinson Hyperlegible Next Variable",`,
    );
    expect(stack(":root[data-page-font=sans] body")).toStartWith(
      `${SANS}var(--font-sans),`,
    );
    // `classic` names Arial directly, never the variable.
    expect(css).toMatch(
      /\.tiptap\.ProseMirror \{ font-family: Arial, sans-serif;/,
    );
  });
});
