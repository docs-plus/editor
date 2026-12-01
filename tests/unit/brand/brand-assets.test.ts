/**
 * The mark has one geometry source, `lib/brand/mark.ts` (brand design
 * §2.5, B1): every committed brand file is what `scripts/brand-assets.ts`
 * generates from it, and the Satori and in-app renderers draw the same
 * rectangles.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BrandMark } from "@/components/brand";
import {
  faviconSvg,
  markSvg,
  PLATED_1024,
  platedMark,
  UNPLATED_SMALL,
  unplatedMark,
} from "@/lib/brand/mark";
import { TinyDocyMark } from "@/lib/icons";
import { decodePng, packIco, parseIco } from "@/scripts/brand/raster";
import { brandAssets, sameAsset } from "@/scripts/brand-assets";

const ROOT = resolve(import.meta.dir, "../../..");

/** The `<rect …/>` elements of an SVG, attribute order as written. */
function rects(svg: string): string[] {
  return [...svg.matchAll(/<rect\b([^>]*?)\/?>/g)].map((match) =>
    (match[1] ?? "")
      .replace(/ data-layer="[a-z]+"/, "")
      .replace(/url\(#[^)]+\)/, "url(#g)"),
  );
}

describe("committed brand files", () => {
  test("match lib/brand/mark.ts (bun scripts/brand-assets.ts --check)", () => {
    const run = Bun.spawnSync(["bun", "scripts/brand-assets.ts", "--check"], {
      cwd: ROOT,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  }, 30_000);

  test("include the favicons Next serves and a master per variant", () => {
    const paths = brandAssets().map((asset) => asset.path);
    expect(paths).toContain("app/icon.svg");
    expect(paths).toContain("app/favicon.ico");
    for (const palette of ["amber", "dark", "sandbox"])
      for (const shape of ["square", "rounded", "maskable"])
        expect(paths).toContain(`brand/masters/plated-${palette}-${shape}.svg`);
  });

  test("favicon.ico holds the hand-tuned 16 px frame and a 32 px frame", () => {
    const frames = parseIco(readFileSync(join(ROOT, "app/favicon.ico")));
    expect(frames.map((png) => decodePng(png).width)).toEqual([16, 32]);
  });

  test("the icon.svg favicon switches palette in dark mode", () => {
    const svg = readFileSync(join(ROOT, "app/icon.svg"), "utf8");
    expect(svg).toBe(faviconSvg());
    expect(svg).toContain("@media (prefers-color-scheme: dark)");
    expect(svg).toContain("fill:#fe9a00");
  });
});

describe("drift check", () => {
  test("compares ICO frames by pixels and catches a changed pixel", () => {
    const frames = parseIco(readFileSync(join(ROOT, "app/favicon.ico")));
    const ico = packIco(frames);
    expect(sameAsset("ico", ico, Buffer.from(ico))).toBe(true);

    const decoded = decodePng(frames[0] ?? Buffer.alloc(0));
    expect(decoded.rgba.length).toBe(16 * 16 * 4);
    expect(sameAsset("ico", ico, packIco([frames[1] ?? ico]))).toBe(false);
    expect(sameAsset("ico", ico, Buffer.from("not an icon"))).toBe(false);
  });

  test("compares SVGs byte for byte", () => {
    const svg = Buffer.from(markSvg(platedMark()));
    expect(sameAsset("svg", svg, Buffer.from(svg))).toBe(true);
    expect(sameAsset("svg", svg, Buffer.from(`${svg} `))).toBe(false);
  });
});

describe("geometry", () => {
  test("the plated page is centred and keeps the A-series ratio", () => {
    const { page } = PLATED_1024;
    expect(page.x + page.w / 2).toBe(512);
    expect(page.y + page.h / 2).toBe(512);
    expect(page.h / page.w).toBeCloseTo(Math.SQRT2, 1);
  });

  test("the maskable page stays inside the r = 0.4 safe circle", () => {
    const page = platedMark("maskable").layers.find((l) => l.name === "page");
    if (!page) throw new Error("no page layer");
    const corner = Math.hypot(page.x - 512, page.y - 512);
    expect(corner).toBeLessThan(0.4 * 1024);
    expect(page.w / 2).toBeCloseTo(226, 0); // 226 px on a 512 canvas
  });

  test("small sizes drop the lines and sit on whole pixels", () => {
    for (const [size, geometry] of Object.entries(UNPLATED_SMALL)) {
      expect(geometry.lines).toHaveLength(0);
      for (const rect of [geometry.page, geometry.title]) {
        for (const n of [rect.x, rect.y, rect.w, rect.h])
          expect(Number.isInteger(n)).toBe(true);
        expect(rect.x + rect.w).toBeLessThanOrEqual(Number(size));
      }
    }
    expect(unplatedMark("amber", 16).canvas).toBe(16);
  });
});

describe("renderers", () => {
  test("TinyDocyMark draws the plated master's rectangles", () => {
    const html = renderToStaticMarkup(createElement(TinyDocyMark));
    expect(rects(html)).toEqual(rects(markSvg(platedMark("rounded"))));
    expect(html).toContain('aria-hidden="true"');
  });

  test("BrandMark is the master SVG as an image, never a font glyph", () => {
    const html = renderToStaticMarkup(
      createElement(BrandMark, { size: 180, variant: "square" }),
    );
    const src = /src="data:image\/svg\+xml;base64,([^"]+)"/.exec(html)?.[1];
    expect(atob(src ?? "")).toBe(markSvg(platedMark("square"), { size: 180 }));
  });
});
