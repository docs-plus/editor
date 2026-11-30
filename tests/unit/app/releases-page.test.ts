/**
 * `/releases` and its feed (brand design B6) stay dark until the product
 * pages launch: with `NEXT_PUBLIC_PRODUCT_PAGES` unset the feed is a 404
 * and the sitemap leaves them out; with it on they serve.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { importFresh, resetModules } from "../../helpers/import-fresh";

const ORIGINAL = process.env.NEXT_PUBLIC_PRODUCT_PAGES;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
  else process.env.NEXT_PUBLIC_PRODUCT_PAGES = ORIGINAL;
  resetModules();
});

type FeedRoute = { GET: () => Response };
type Sitemap = { default: () => { url: string }[] };

describe("with the product pages off (the default)", () => {
  test("the feed is a 404 and the sitemap has no /releases", async () => {
    delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
    const route = await importFresh<FeedRoute>(
      "@/app/releases/feed.xml/route.web",
    );
    expect(route.GET().status).toBe(404);
    const sitemap = await importFresh<Sitemap>("@/app/sitemap");
    expect(sitemap.default().map((entry) => entry.url)).not.toContain(
      "https://tiny.docs.plus/releases",
    );
  });
});

type Page = { generateMetadata: () => Record<string, unknown> };

describe("the page's metadata", () => {
  test("is empty while off, so the 404 says nothing about the product", async () => {
    delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
    const page = await importFresh<Page>("@/app/releases/page.web");
    expect(page.generateMetadata()).toEqual({});
  });

  test("on, has the title, canonical and feed link", async () => {
    process.env.NEXT_PUBLIC_PRODUCT_PAGES = "1";
    const page = await importFresh<Page>("@/app/releases/page.web");
    expect(page.generateMetadata()).toMatchObject({
      alternates: {
        canonical: "/releases",
        types: { "application/atom+xml": [{ url: "/releases/feed.xml" }] },
      },
    });
  });
});

describe("with NEXT_PUBLIC_PRODUCT_PAGES=1", () => {
  test("the feed serves Atom and the sitemap lists /releases", async () => {
    process.env.NEXT_PUBLIC_PRODUCT_PAGES = "1";
    const route = await importFresh<FeedRoute>(
      "@/app/releases/feed.xml/route.web",
    );
    const response = route.GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/atom+xml; charset=utf-8",
    );
    expect(await response.text()).toContain(
      "<title>TinyDocy release notes</title>",
    );
    const sitemap = await importFresh<Sitemap>("@/app/sitemap");
    expect(sitemap.default().map((entry) => entry.url)).toContain(
      "https://tiny.docs.plus/releases",
    );
  });
});

describe("ReleaseSection", () => {
  test("anchors the version and labels a security release", async () => {
    const { ReleaseSection } = await import(
      "@/components/whats-new/release-section"
    );
    const html = renderToStaticMarkup(
      createElement(ReleaseSection, {
        release: {
          version: "1.1.1",
          date: "2026-12-01",
          channel: "Stable",
          formats: "Library format 2",
          bullets: [
            [
              { kind: "strong", text: "Security:" },
              { kind: "text", text: " updates Electron." },
            ],
          ],
        },
      }),
    );
    expect(html).toContain(
      '<h2 id="1-1-1" class="wn-version">TinyDocy 1.1.1</h2>',
    );
    expect(html).toContain(
      '<time dateTime="2026-12-01">1 December 2026</time>',
    );
    expect(html).toContain(
      '<span class="wn-channel wn-security">Security</span>',
    );
  });
});
