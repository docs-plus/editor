/**
 * The web library's image store in a real engine (W11; image store spec
 * §3.3, §7, §8): `IdbBlobStore` keeps image bytes in the browser's real
 * IndexedDB across a reload, renders them through object URLs that are all
 * revoked once the views and the editor go, and turns a real
 * `QuotaExceededError` (Chromium's quota override, web library §10) into
 * the spec's copy without storing anything.
 *
 * The library route is W4's, so the spec bundles the store with `Bun.build`
 * and serves it from a route: no dev server.
 */
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
// https: Web Crypto (`crypto.subtle`) exists only in secure contexts.
const ORIGIN = "https://idb-blob-store.test";

let bundle: Promise<string> | undefined;

async function build(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [
      path.join(ROOT, "tests/e2e/helpers/idb-blob-store-harness.ts"),
    ],
    target: "browser",
    format: "esm",
    define: { "process.env.NODE_ENV": '"production"' },
    // The editor modules read other `process.env` flags at import.
    banner: "globalThis.process ??= { env: {} };",
  });
  if (!result.success) throw new AggregateError(result.logs, "bundle failed");
  return result.outputs[0].text();
}

async function openHarness(page: Page): Promise<void> {
  bundle ??= build();
  const js = await bundle;
  await page.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/")
      return route.fulfill({
        body: '<!doctype html><script type="module" src="/harness.js"></script>',
        contentType: "text/html",
      });
    if (pathname === "/harness.js")
      return route.fulfill({ body: js, contentType: "text/javascript" });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => typeof window.__blobs === "object");
}

test.describe("image store, web adapter (real IndexedDB)", () => {
  test("stores bytes across a reload and revokes every object URL", async ({
    page,
  }) => {
    await openHarness(page);
    const first = await page.evaluate(() => window.__blobs.put(64));
    const second = await page.evaluate(() => window.__blobs.put(32));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    await page.reload();
    await page.waitForFunction(() => typeof window.__blobs === "object");
    expect(
      await page.evaluate(
        (hexes) => window.__blobs.has(hexes),
        [first.hex, "0".repeat(64), second.hex],
      ),
    ).toEqual([first.hex, second.hex]);

    const widths = await page.evaluate(
      async ([a, b]) => [
        await window.__blobs.render(a),
        await window.__blobs.render(b),
        await window.__blobs.render(a),
        await window.__blobs.render("e".repeat(64)),
      ],
      [first.hex, second.hex],
    );
    expect(widths).toEqual([64, 32, 64, -1]);
    await page.evaluate(() => window.__blobs.teardown());
    expect(await page.evaluate(() => window.__blobs.urls())).toEqual({
      created: 2,
      revoked: 2,
    });
  });

  test("a full origin refuses the image with the spec copy and stores nothing", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== "chromium",
      "the quota override is a Chromium DevTools command",
    );
    // Chromium applies a quota override only to an origin that hasn't
    // written yet, so it goes first: room for the library's own rows, not
    // for a 1 MB image. `estimate()` keeps reporting the real quota.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", {
      origin: ORIGIN,
      quotaSize: 256 * 1024,
    });
    await openHarness(page);
    const refused = await page.evaluate(() => window.__blobs.put(512));
    expect(refused).toEqual({
      ok: false,
      message:
        "Your browser is out of space for TinyDocy. Export or delete some documents, then try again.",
    });
    expect(await page.evaluate(() => window.__blobs.totals())).toEqual({
      count: 0,
      bytes: 0,
    });
    // Nothing was left behind: no reference row either. (A second write
    // isn't a check: on Linux, Chromium keeps counting the aborted write
    // against the override, so even a tiny put can be refused there.)
    expect(await page.evaluate(() => window.__blobs.rows())).toEqual([]);
  });
});
