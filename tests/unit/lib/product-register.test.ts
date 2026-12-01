/**
 * The product register (brand design §3.6, §4.6, B7): its copy, the
 * desktop app's JSON-LD node and the llms.txt section, which stay out of
 * the live site until `NEXT_PUBLIC_PRODUCT_PAGES` turns on, and the
 * `/download` share image.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { importFresh, resetModules } from "../../helpers/import-fresh";

const ORIGINAL = process.env.NEXT_PUBLIC_PRODUCT_PAGES;
const ROOT = join(import.meta.dir, "../../..");

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
  else process.env.NEXT_PUBLIC_PRODUCT_PAGES = ORIGINAL;
  resetModules();
});

type SiteConfig = typeof import("@/lib/site-config");
type StructuredData = typeof import("@/lib/structured-data");

function types(data: ReturnType<StructuredData["buildSiteJsonLd"]>) {
  return data["@graph"].map((node) => node["@type"]);
}

describe("off (the default): the live site is unchanged", () => {
  test("no desktop node in JSON-LD and no product section in llms.txt", async () => {
    delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
    const data = await importFresh<StructuredData>("@/lib/structured-data");
    expect(types(data.buildSiteJsonLd())).not.toContain("SoftwareApplication");
    const config = await importFresh<SiteConfig>("@/lib/site-config");
    const llms = config.buildLlmsTxt();
    expect(llms).not.toContain("/download");
    expect(llms).not.toContain(config.PRODUCT_ANSWER);
  });
});

describe("on", () => {
  test("JSON-LD gains the desktop app, with no ratings or reviews", async () => {
    process.env.NEXT_PUBLIC_PRODUCT_PAGES = "1";
    const data = await importFresh<StructuredData>("@/lib/structured-data");
    const graph = data.buildSiteJsonLd()["@graph"] as Record<string, unknown>[];
    const desktop = graph.find(
      (node) => node["@type"] === "SoftwareApplication",
    );
    expect(desktop).toMatchObject({
      "@id": "https://tiny.docs.plus/download#desktop",
      downloadUrl: "https://tiny.docs.plus/download",
      releaseNotes: "https://tiny.docs.plus/releases",
      isAccessibleForFree: true,
      license: "https://opensource.org/licenses/MIT",
      publisher: { "@id": "https://docs.plus/#organization" },
    });
    const json = JSON.stringify(graph);
    expect(json).not.toContain("aggregateRating");
    expect(json).not.toContain("review");
    const code = graph.find((node) => node["@type"] === "SoftwareSourceCode");
    expect(code?.targetProduct).toEqual([
      { "@id": "https://tiny.docs.plus/#app" },
      { "@id": "https://tiny.docs.plus/download#desktop" },
    ]);
  });

  test("llms.txt gains the product answer, links and facts", async () => {
    process.env.NEXT_PUBLIC_PRODUCT_PAGES = "1";
    const config = await importFresh<SiteConfig>("@/lib/site-config");
    const llms = config.buildLlmsTxt();
    expect(llms).toContain(`> ${config.PRODUCT_ANSWER}`);
    expect(llms).toContain("https://tiny.docs.plus/download");
    expect(llms).toContain("https://tiny.docs.plus/releases/feed.xml");
    expect(llms).toContain(config.PRIVACY_PROMISE);
  });
});

describe("the copy", () => {
  test("the privacy promise is the spec's first-run sentence, verbatim", async () => {
    const { PRIVACY_PROMISE } = await import("@/lib/site-config");
    const spec = readFileSync(
      join(
        ROOT,
        "docs/superpowers/specs/2026-11-16-brand-icon-website-design.md",
      ),
      "utf8",
    );
    expect(spec).toContain(`"${PRIVACY_PROMISE}"`);
  });

  test("no word the tone rules forbid (§3.5 rule 4)", async () => {
    const config = await import("@/lib/site-config");
    const copy = [
      config.PRODUCT_ANSWER,
      ...config.PRODUCT_FEATURES,
      config.PRODUCT_PLATFORMS,
      config.DOWNLOAD_TITLE,
      config.DOWNLOAD_DESCRIPTION,
      config.DOWNLOAD_HEADLINE,
      config.DOWNLOAD_SUBHEAD,
    ].join(" ");
    expect(copy).not.toMatch(
      /\b(secure|encrypted|military-grade|forever|simply|just|please)\b|!/i,
    );
    expect(copy).not.toMatch(/we collect nothing/i);
  });
});

describe("the /download share image", () => {
  test("is a 1200 × 630 PNG drawn with the bundled Inter", async () => {
    const { downloadOgImage, DOWNLOAD_OG_SIZE } = await import(
      "@/lib/og/download-og-image"
    );
    const bytes = new Uint8Array(await downloadOgImage().arrayBuffer());
    expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    const view = new DataView(bytes.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([
      DOWNLOAD_OG_SIZE.width,
      DOWNLOAD_OG_SIZE.height,
    ]);
  });
});
