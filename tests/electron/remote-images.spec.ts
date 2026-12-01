/**
 * Remote images in the packaged app (OF2 follow-up; UX §5.3 "Remote images
 * blocked"): a document with remote images opens with the banner and a
 * placeholder per image, and no request reaches the image host:
 * - not from the page: the CSP (`img-src 'self'`) refuses an `<img>`
 *   pointing at it, and the page's own requests are recorded;
 * - not from main: `/_remote/` answers 403 before any fetch while the
 *   document has no consent.
 * The image host is a local server that counts every request it gets
 * (`TINYDOCY_REMOTE_IMAGES_ALLOW_HOST=<its host:port>` lets main fetch from
 * that one authority; the release build has no such hook, and every other
 * loopback address stays refused). Load fetches that one image through
 * main; Load Images saves the consent, loads the rest, and the document
 * reopens with its images and no banner. A redirect to a refused target is
 * never followed, and a `/_remote/` path answers only the window its token
 * was given to.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { remoteImagePath } from "../../lib/assets/remote-image";
import { contractImage } from "../helpers/blob-store-contract";
import { diagnostics, firstPage, type Launched, launch, ROOT } from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

const EDITOR = '.tiptap[contenteditable="true"]';
const PLACEHOLDER = `${EDITOR} [data-remote-media="image"]`;
const REMOTE_IMG = `${EDITOR} img[src^="/_remote/"]`;
const BANNER = '[data-testid="remote-images-banner"]';

let current: Launched | null = null;
let server: Server | null = null;
let refusedServer: Server | null = null;
/** Every request the image host received, by path. */
const hits: string[] = [];
/** Every request the second (never allowed) server received. */
const refusedHits: string[] = [];
let origin = "";
let refusedOrigin = "";

test.beforeAll(async () => {
  const png = contractImage(44);
  server = createServer((request, response) => {
    hits.push(request.url ?? "");
    const to = new URL(request.url ?? "/", "http://x").searchParams.get("to");
    if (to) {
      response.writeHead(302, { location: to });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "image/png" });
    response.end(Buffer.from(png));
  });
  refusedServer = createServer((request, response) => {
    refusedHits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "image/png" });
    response.end(Buffer.from(png));
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) =>
    refusedServer?.listen(0, "127.0.0.1", resolve),
  );
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  refusedOrigin = `http://127.0.0.1:${(refusedServer.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await new Promise((resolve) => refusedServer?.close(resolve));
});

/** Main may fetch from the image host only (an exact host:port). */
const appEnv = () => ({
  TINYDOCY_REMOTE_IMAGES_ALLOW_HOST: new URL(origin).host,
});

/** This window's `/_remote/` token for `docId` (`remoteImages.get`). */
async function tokenOf(page: Page, docId: string): Promise<string> {
  const result = await invoke(page, "remoteImages.get", { docId });
  return (result.value as { token: string }).token;
}

const status = (page: Page, path: string) =>
  page.evaluate(
    (p) =>
      fetch(`app://tinydocy${p}`).then(
        (r) => r.status,
        () => "blocked",
      ),
    path,
  );

test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function invoke(page: Page, channel: string, args: unknown) {
  return page.evaluate(
    ([c, a]) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(c, a),
    [channel, args] as const,
  );
}

/** A Local document with two remote images, written through the bridge. */
async function seed(page: Page, title: string, srcs: string[]) {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  heading.insert(0, [new Y.XmlText(title)]);
  const images = srcs.map((src, index) => {
    const image = new Y.XmlElement("image");
    image.setAttribute("src", src);
    image.setAttribute("alt", `Photo ${index + 1}`);
    return image;
  });
  doc.getXmlFragment("default").insert(0, [heading, ...images]);
  const id = randomUUID();
  const update = Array.from(Y.encodeStateAsUpdate(doc));
  const steps = [
    await invoke(page, "index.createDoc", { id, title }),
    await invoke(page, "doc.flush", {}),
    await invoke(page, "doc.open", { docId: id }),
    await invoke(page, "doc.append", {
      docId: id,
      record: { origin: "local", update: new Uint8Array(update), title },
    }),
    await invoke(page, "doc.close", { docId: id }),
  ];
  expect(steps.map((step) => step.ok)).toEqual([true, true, true, true, true]);
  return id;
}

async function openFromSidebar(page: Page, title: string) {
  await page
    .getByRole("tree", { name: "Library" })
    .getByRole("treeitem", { name: new RegExp(title) })
    .click();
  await expect(page.locator(`${EDITOR} h1`).first()).toHaveText(title);
}

/** The first `<img>` of `selector`'s natural width once decoded (0 before). */
const naturalWidth = (page: Page, index: number) =>
  page
    .locator(REMOTE_IMG)
    .nth(index)
    .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0));

/** Design-review shots: light and dark, desktop width and 390 px. */
async function shots(launched: Launched, page: Page, name: string) {
  const results = join(ROOT, "test-results-electron");
  mkdirSync(results, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      theme === "dark",
    );
    for (const width of [1280, 390]) {
      await launched.app.evaluate(({ BrowserWindow }, w) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setMinimumSize(320, 400);
        window.setContentSize(w, 820);
      }, width);
      await page.waitForTimeout(150);
      const file = `${name}-${theme}-${width}.png`;
      await page.screenshot({ path: join(results, file) });
      const design = process.env.DESIGN_SHOTS;
      if (design) {
        mkdirSync(design, { recursive: true });
        copyFileSync(join(results, file), join(design, file));
      }
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await launched.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820),
  );
}

test("remote images wait for consent: nothing reaches the host until Load", async () => {
  hits.length = 0;
  current = await launch({ env: appEnv() });
  const launched = current;
  const page = await firstPage(launched.app);
  const fromPage: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(origin)) fromPage.push(request.url());
  });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  const first = `${origin}/first.png`;
  const second = `${origin}/second.png`;
  const docId = await seed(page, "Holiday", [first, second]);
  await openFromSidebar(page, "Holiday");

  // Opened: the banner with the document, a placeholder per image.
  const banner = page.locator(BANNER);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAccessibleName("Images from the internet");
  await expect(banner).toContainText(
    "This document has images from the internet. Loading them tells those sites you opened it.",
  );
  const loadImages = banner.getByRole("button", { name: "Load Images" });
  await expect(loadImages).toHaveAccessibleDescription(
    "Always load images in this document",
  );
  await expect(page.locator(PLACEHOLDER)).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Load image from 127.0.0.1" }).first(),
  ).toBeVisible();
  await expect(page.locator(REMOTE_IMG)).toHaveCount(0);

  // Main refuses the route without consent, before fetching anything.
  expect(
    await status(page, remoteImagePath(await tokenOf(page, docId), first)),
  ).toBe(403);

  // The CSP refuses an <img> pointing at the host, whoever adds it.
  const violation = await page.evaluate(
    (src) =>
      new Promise<string>((resolve) => {
        document.addEventListener(
          "securitypolicyviolation",
          (event) => resolve(event.violatedDirective),
          { once: true },
        );
        const img = document.createElement("img");
        img.src = src;
        document.body.append(img);
        setTimeout(() => resolve("none"), 3_000);
      }),
    `${origin}/csp.png`,
  );
  expect(violation).toBe("img-src");
  await page.waitForTimeout(500);
  expect(hits).toEqual([]);
  await shots(launched, page, "remote-images-banner");

  // Load on one image: main fetches that one, the page draws it from app://.
  await page.locator(PLACEHOLDER).first().getByRole("button").click();
  await expect(page.locator(REMOTE_IMG)).toHaveCount(1);
  await expect.poll(() => naturalWidth(page, 0)).toBeGreaterThan(0);
  expect(hits).toEqual(["/first.png"]);
  await expect(page.locator(PLACEHOLDER)).toHaveCount(1);

  // Load Images: remembered for this document; the rest loads.
  await loadImages.click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator(REMOTE_IMG)).toHaveCount(2);
  await expect.poll(() => naturalWidth(page, 1)).toBeGreaterThan(0);
  expect(hits.filter((hit) => hit === "/second.png").length).toBe(1);
  expect(await invoke(page, "remoteImages.get", { docId })).toMatchObject({
    ok: true,
    value: { on: true },
  });

  // Reopened (a reload): the images load at once, with no banner.
  await invoke(page, "doc.flush", {});
  await page.reload();
  await expect(page.locator(REMOTE_IMG)).toHaveCount(2, { timeout: 60_000 });
  await expect(page.locator(BANNER)).toHaveCount(0);
  await expect(page.locator(PLACEHOLDER)).toHaveCount(0);

  // The page asked the image host for nothing but the CSP probe, which
  // the CSP stopped before it left (the server never saw it).
  expect(fromPage).toEqual([`${origin}/csp.png`]);
  expect(hits).not.toContain("/csp.png");
  const events = (await diagnostics(launched.app)).map((e) => e.event);
  expect(events).toContain("remote_image_refused");
  expect(events).toContain("remote_image_loaded");
});

test("a document opened without consent stays offline, and Load is per window session", async () => {
  hits.length = 0;
  current = await launch({ env: appEnv() });
  const page = await firstPage(current.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const src = `${origin}/once.png`;
  const docId = await seed(page, "Once", [src]);
  await openFromSidebar(page, "Once");
  await expect(page.locator(PLACEHOLDER)).toHaveCount(1);

  await page.locator(PLACEHOLDER).getByRole("button").click();
  await expect(page.locator(REMOTE_IMG)).toHaveCount(1);
  expect(hits).toEqual(["/once.png"]);

  // A reload is a new page: the one-image Load is gone, nothing is fetched.
  await invoke(page, "doc.flush", {});
  await page.reload();
  await expect(page.locator(PLACEHOLDER)).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator(BANNER)).toBeVisible();
  expect(
    await status(page, remoteImagePath(await tokenOf(page, docId), src)),
  ).toBe(403);
  expect(hits).toEqual(["/once.png"]);
});

test("a redirect to a refused target is never followed, and a token answers its own window only", async () => {
  hits.length = 0;
  refusedHits.length = 0;
  current = await launch({ env: appEnv() });
  const launched = current;
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // The allowed host redirects to hosts main must refuse: another loopback
  // port, the same through a trailing-dot name.
  const refusedPort = new URL(refusedOrigin).port;
  const redirects = [
    `${refusedOrigin}/x.png`,
    `http://localhost.:${refusedPort}/y.png`,
  ].map((to) => `${origin}/r.png?to=${encodeURIComponent(to)}`);
  const docId = await seed(page, "Redirects", [
    ...redirects,
    `${origin}/ok.png`,
  ]);
  await openFromSidebar(page, "Redirects");
  await page
    .locator(BANNER)
    .getByRole("button", { name: "Load Images" })
    .click();
  await expect(page.locator(REMOTE_IMG)).toHaveCount(3);
  await expect.poll(() => naturalWidth(page, 2)).toBeGreaterThan(0);
  await expect
    .poll(() => hits.filter((hit) => hit.startsWith("/r.png")).length)
    .toBe(2);
  // Both redirected images failed; the refused server never heard of them.
  await page.waitForTimeout(500);
  expect(await naturalWidth(page, 0)).toBe(0);
  expect(await naturalWidth(page, 1)).toBe(0);
  expect(refusedHits).toEqual([]);
  const events = (await diagnostics(launched.app)).map((e) => e.event);
  expect(events).toContain("remote_image_failed");

  // Another window can't use this window's token, even for a consented,
  // open document; this window can.
  const path = remoteImagePath(await tokenOf(page, docId), `${origin}/ok.png`);
  expect(await status(page, path)).toBe(200);
  const before = hits.length;
  const otherId = await seed(page, "Elsewhere", []);
  const opened = launched.app.waitForEvent("window");
  await invoke(page, "app.openWindow", { docId: otherId });
  const other = await opened;
  await other.waitForLoadState("domcontentloaded");
  await other.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  expect(await status(other, path)).toBe("blocked");
  expect(hits.length).toBe(before);
  expect((await diagnostics(launched.app)).map((e) => e.event)).toContain(
    "remote_image_sender_refused",
  );
});
