/**
 * OB4: `/download` (brand design §4.2) and `PRIVATE_OPTIONS` (onboarding
 * design §1.6): OS detection, build names, the release record reader, and
 * the private options on every surface only with the product pages on.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";

import {
  buildLabel,
  buildNote,
  chosenFile,
  downloadLinkName,
  isBeta,
  primaryFile,
  releaseDay,
  signingOf,
} from "@/components/download/download-words";
import {
  feedHostOf,
  readDesktopRelease,
} from "@/components/download/read-release";
import type { DesktopRelease } from "@/lib/desktop-release";
import { detectDownload, formatBytes } from "@/lib/download-detect";

import { importFresh, resetModules } from "../../helpers/import-fresh";

const ROOT = join(import.meta.dir, "../../..");
const SAMPLE = join(ROOT, "tests/fixtures/desktop-release.sample.json");
const sample = readDesktopRelease(SAMPLE) as DesktopRelease;

const ORIGINAL = process.env.NEXT_PUBLIC_PRODUCT_PAGES;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
  else process.env.NEXT_PUBLIC_PRODUCT_PAGES = ORIGINAL;
  resetModules();
});

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";

describe("detectDownload", () => {
  test("userAgentData first, then the UA string", () => {
    expect(
      detectDownload({
        platform: "Windows",
        userAgent: MAC_UA,
        maxTouchPoints: 0,
      }),
    ).toEqual({ kind: "windows" });
    expect(
      detectDownload({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
        maxTouchPoints: 0,
      }),
    ).toEqual({ kind: "linux" });
  });

  test("a Mac defaults to Apple Silicon unless Chromium says x86", () => {
    expect(detectDownload({ userAgent: MAC_UA, maxTouchPoints: 0 })).toEqual({
      kind: "mac",
      arch: "arm64",
      archKnown: false,
    });
    expect(
      detectDownload({
        platform: "macOS",
        userAgent: MAC_UA,
        maxTouchPoints: 0,
        architecture: "x86",
      }),
    ).toEqual({ kind: "mac", arch: "x64", archKnown: true });
  });

  test("phones and iPads (a Mac UA with touch) get the browser note", () => {
    expect(
      detectDownload({
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
        maxTouchPoints: 5,
      }).kind,
    ).toBe("phone");
    expect(detectDownload({ userAgent: MAC_UA, maxTouchPoints: 5 }).kind).toBe(
      "phone",
    );
    expect(
      detectDownload({ userAgent: "curl/8.0", maxTouchPoints: 0 }).kind,
    ).toBe("unknown");
  });
});

describe("build words", () => {
  test("links are named in full (§4.2 accessibility)", () => {
    const mac = primaryFile(sample, "mac", "arm64");
    expect(mac && downloadLinkName(mac)).toBe(
      "Download for Mac, Apple Silicon, DMG, 149 MB",
    );
    const appImage = sample.files.find((f) => f.format === "AppImage");
    expect(appImage && buildLabel(appImage)).toBe("Linux, x64, AppImage");
    expect(appImage && buildNote(appImage)).toContain("libfuse2t64");
    expect(primaryFile(sample, "linux")?.format).toBe("deb");
    expect(formatBytes(1)).toBe("1 MB");
  });

  test("the release's facts", () => {
    expect(isBeta(sample)).toBe(true);
    expect(isBeta({ ...sample, version: "1.0.0", channel: "stable" })).toBe(
      false,
    );
    expect(feedHostOf(sample)).toBe("releases.example.test");
    expect(releaseDay("2027-03-08")).toBe("8 Mar 2027");
  });

  test("no record, or one with no files, reads as no release", () => {
    expect(readDesktopRelease(join(ROOT, "nope.json"))).toBeNull();
    expect(sample.files).toHaveLength(5);
  });
});

describe("#293 review", () => {
  test("files must be https on one feed host, or there's no release", () => {
    const http = {
      ...sample,
      files: sample.files.map((file, i) =>
        i === 0 ? { ...file, url: file.url.replace("https:", "http:") } : file,
      ),
    };
    expect(feedHostOf(http)).toBeNull();
    const twoHosts = {
      ...sample,
      files: sample.files.map((file, i) =>
        i === 0 ? { ...file, url: "https://elsewhere.test/x.dmg" } : file,
      ),
    };
    expect(feedHostOf(twoHosts)).toBeNull();
  });

  test("signing reads as unsigned unless the record names who signed", () => {
    expect(signingOf(sample)).toEqual({ mac: null, windows: null });
    expect(
      signingOf({
        ...sample,
        signing: { mac: "Developer ID Application: X (T1)", windows: " " },
      }),
    ).toEqual({ mac: "Developer ID Application: X (T1)", windows: null });
  });

  test("the hero's build for each detection", () => {
    expect(chosenFile(sample, { kind: "mac", arch: "x64" })?.arch).toBe("x64");
    expect(chosenFile(sample, { kind: "mac", arch: "arm64" })?.arch).toBe(
      "arm64",
    );
    expect(chosenFile(sample, { kind: "linux" })?.format).toBe("deb");
    expect(chosenFile(sample, { kind: "phone" })).toBeNull();
    expect(chosenFile(sample, null)).toBeNull();
  });
});

describe("PRIVATE_OPTIONS (§1.6)", () => {
  test("off: no surface says it", async () => {
    delete process.env.NEXT_PUBLIC_PRODUCT_PAGES;
    const config =
      await importFresh<typeof import("@/lib/site-config")>(
        "@/lib/site-config",
      );
    expect(config.buildLlmsTxt()).not.toContain(config.PRIVATE_OPTIONS);
    const data = await importFresh<typeof import("@/lib/structured-data")>(
      "@/lib/structured-data",
    );
    expect(JSON.stringify(data.buildSiteJsonLd())).not.toContain(
      "For private documents",
    );
  });

  test("on: llms.txt and JSON-LD carry it, and the intro reads it exactly", async () => {
    process.env.NEXT_PUBLIC_PRODUCT_PAGES = "1";
    const config =
      await importFresh<typeof import("@/lib/site-config")>(
        "@/lib/site-config",
      );
    expect(config.buildLlmsTxt()).toContain(config.PRIVATE_OPTIONS);
    const data = await importFresh<typeof import("@/lib/structured-data")>(
      "@/lib/structured-data",
    );
    expect(JSON.stringify(data.buildSiteJsonLd())).toContain(
      config.PRIVATE_OPTIONS,
    );
    const { PrivateOptions } = await importFresh<
      typeof import("@/components/site-intro/site-intro")
    >("@/components/site-intro/site-intro");
    const html = renderToStaticMarkup(PrivateOptions());
    const text = html
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    expect(text).toBe(config.PRIVATE_OPTIONS);
    expect(html).toContain('href="/download"');
    // My documents on this site until LIBRARY_HOST exists (2026-12-06).
    expect(html).toContain('href="/library"');
  });
});

describe("LIBRARY_HREF", () => {
  test("go to /library on this site until it has its own origin", async () => {
    const { libraryHref } =
      await importFresh<typeof import("@/lib/site-config")>(
        "@/lib/site-config",
      );
    expect(libraryHref(undefined)).toBe("/library");
    expect(libraryHref("")).toBe("/library");
    expect(libraryHref("https://my.example.test/")).toBe(
      "https://my.example.test/",
    );
  });
});
