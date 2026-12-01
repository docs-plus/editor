/**
 * The mark has one geometry source, `lib/brand/mark.ts` (brand design
 * §2.5, B1 and B2): every committed brand file, web and desktop, is what
 * `scripts/brand-assets.ts` generates from it, and the Satori and in-app
 * renderers draw the same rectangles.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BrandMark } from "@/components/brand";
import { documentIconSvg } from "@/lib/brand/document-icon";
import {
  faviconSvg,
  markSvg,
  PLATED_1024,
  platedMark,
  UNPLATED_SMALL,
  unplatedMark,
} from "@/lib/brand/mark";
import { TinyDocyMark } from "@/lib/icons";
import {
  decodePng,
  ICNS_TYPES,
  packIco,
  parseIcns,
  parseIco,
} from "@/scripts/brand/raster";
import {
  brandAssets,
  orphanFiles,
  sameAsset,
  TINYDOC_MIME_XML,
} from "@/scripts/brand-assets";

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
  test("finds a committed file the generator no longer writes", () => {
    expect(orphanFiles()).toEqual([]);
    const orphan = "brand/masters/renamed-master.svg";
    writeFileSync(join(ROOT, orphan), "<svg/>");
    try {
      expect(orphanFiles()).toEqual([orphan]);
    } finally {
      rmSync(join(ROOT, orphan));
    }
  });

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
    expect(sameAsset("text", svg, Buffer.from(svg))).toBe(true);
    expect(sameAsset("text", svg, Buffer.from(`${svg} `))).toBe(false);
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

describe("desktop icons (B2)", () => {
  const RESOURCES = join(ROOT, "desktop/build/resources");

  test("icon.icns and tinydoc.icns carry every macOS size as PNG", () => {
    for (const file of ["icon.icns", "tinydoc.icns"]) {
      const chunks = parseIcns(readFileSync(join(RESOURCES, file)));
      expect(chunks.map((chunk) => chunk.type)).toEqual(
        ICNS_TYPES.map(({ type }) => type),
      );
      for (const [i, chunk] of chunks.entries())
        expect(decodePng(chunk.data).width).toBe(ICNS_TYPES[i]?.size ?? 0);
    }
  });

  test("the Windows icons hold the hand-tuned small frames and 256", () => {
    const widths = (file: string) =>
      parseIco(readFileSync(join(RESOURCES, file))).map(
        (png) => decodePng(png).width,
      );
    expect(widths("icon.ico")).toEqual([
      16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256,
    ]);
    expect(widths("tinydoc.ico")).toEqual([16, 20, 24, 32, 48, 64, 256]);
  });

  test("Linux gets a scalable app icon named after the executable", () => {
    const svg = readFileSync(
      join(RESOURCES, "linux/hicolor/scalable/apps/tinydocy.svg"),
      "utf8",
    );
    expect(svg).toBe(markSvg(unplatedMark("amber")));
  });

  test("the macOS art is Apple's 824 px template", () => {
    const plate = platedMark("macos").layers[0];
    expect(plate).toMatchObject({ x: 100, y: 100, w: 824, h: 824 });
  });

  test("the document icon has a fold and the plated mark, unlike the app", () => {
    const svg = documentIconSvg(256);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg.match(/<path /g)).toHaveLength(2);
    for (const rect of rects(markSvg(platedMark("rounded"))))
      expect(rects(svg)).toContain(rect);
  });

  test("electron-builder reads the generated icons and the Linux MIME entry", () => {
    const config = readFileSync(
      join(ROOT, "desktop/build/electron-builder.yml"),
      "utf8",
    );
    expect(config).toContain("buildResources: resources");
    expect(config).toContain("icon: tinydoc");
    expect(config).toContain("mimeTypes: [application/x-tinydoc]");
    const fpm = [...config.matchAll(/- (resources\/[^=]+)=/g)].map(
      (match) => match[1] ?? "",
    );
    expect(fpm.length).toBe(2);
    for (const source of fpm)
      expect(
        Bun.file(join(ROOT, "desktop/build", source)).size,
      ).toBeGreaterThan(0);
    expect(
      readFileSync(join(RESOURCES, "linux/tinydocy-mime.xml"), "utf8"),
    ).toBe(TINYDOC_MIME_XML);
  });
});
