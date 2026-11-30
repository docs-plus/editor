/**
 * #218 review: the bundled page fonts' fallback faces carry metric
 * overrides that keep the swap small. They are `next/font`'s formula over
 * the Capsize metrics Next ships; this recomputes them, so an edit to
 * either side can't drift silently.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
