/**
 * P4.4d-3: images in the web `/s/` view against a real share server
 * (`HOCUS_SHARES` and `HOCUS_ASSETS` on, its own spawned Hocus, the P4.4d-1
 * endpoints). A reader sees an uploaded image, drawn from a verified
 * `blob:` URL; an image nobody uploaded yet shows the quiet "not shared
 * yet" label and appears once its bytes are uploaded (the server's
 * `asset_available`, or the retry); the token goes only in
 * `Authorization`, never in a URL or the page. Needs the Next.js dev
 * server built with `NEXT_PUBLIC_SHARES=1` (CI sets it).
 */
import { createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";

import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { HKDF_LABELS } from "@/lib/crypto/labels";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

// CSP `connect-src` pins the default collab host; this spec talks to its own.
test.use({ bypassCSP: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let hocus: SpawnedHocus;
let httpOrigin: string;
let appOrigin: string;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const hkdf = (input: Uint8Array, label: string) =>
  new Uint8Array(hkdfSync("sha256", input, new Uint8Array(0), label, 32));
const sha = (text: string) =>
  b64(createHash("sha256").update(unb64(text)).digest());
const hexOf = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

type Share = {
  id: string;
  e: string;
  v: string;
  authEdit: string;
  authView: string;
};

/** Creates a share the way a client does (S1): secrets here, hashes to the server. */
async function createShare(): Promise<Share> {
  const e = b64(randomBytes(16));
  const owner = b64(randomBytes(16));
  const v = b64(hkdf(unb64(e), HKDF_LABELS.view));
  const authEdit = b64(hkdf(unb64(e), HKDF_LABELS.authEdit));
  const authView = b64(hkdf(unb64(v), HKDF_LABELS.authView));
  const response = await fetch(`${httpOrigin}/api/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({
      lineage: randomUUID(),
      edit_hash: sha(authEdit),
      view_hash: sha(authView),
      owner_hash: sha(owner),
      schema: 3,
    }),
  });
  expect(response.status).toBe(201);
  const { share_id: id } = (await response.json()) as { share_id: string };
  return { id, e, v, authEdit, authView };
}

/** Uploads an image the way the desktop does (P4.4d-2), with the edit token. */
async function upload(share: Share, bytes: Uint8Array): Promise<void> {
  const response = await fetch(
    `${httpOrigin}/api/shares/${share.id}/assets/${hexOf(bytes)}`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${share.authEdit}`,
        "content-type": "image/png",
      },
      body: bytes as Uint8Array<ArrayBuffer>,
    },
  );
  expect(response.status).toBe(201);
}

type Opened = {
  context: BrowserContext;
  page: Page;
  /** Every request: URL and Authorization header. */
  requests: { url: string; auth: string | undefined }[];
  /** Every WebSocket's URL. */
  sockets: string[];
};

async function open(
  browser: Browser,
  url: string,
  options: Parameters<Browser["newContext"]>[0] = {},
): Promise<Opened> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.addInitScript((wsUrl) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = wsUrl;
  }, hocus.url);
  const requests: Opened["requests"] = [];
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  page.on("request", (request) =>
    requests.push({
      url: request.url(),
      auth: request.headers().authorization,
    }),
  );
  await page.goto(url);
  await page.getByRole("button", { name: "Continue in browser" }).click();
  await expect(page.locator(".tiptap")).toBeVisible({ timeout: 20_000 });
  return { context, page, requests, sockets };
}

/** Adds image nodes for `hexes` at the end of the document (the editor's own command). */
async function insertImages(page: Page, hexes: string[]) {
  await page.waitForFunction(
    () => (window as { __tiptap_editor?: unknown }).__tiptap_editor,
  );
  await page.evaluate((list) => {
    const editor = (
      window as unknown as {
        __tiptap_editor: {
          chain(): {
            focus(at: "end"): {
              insertContent(content: unknown): { run(): boolean };
            };
          };
        };
      }
    ).__tiptap_editor;
    editor
      .chain()
      .focus("end")
      .insertContent([
        ...list.map((hex) => ({
          type: "image",
          attrs: { src: `asset:sha256-${hex}` },
        })),
        { type: "paragraph" },
      ])
      .run();
  }, hexes);
}

/** Images drawn from a decoded `blob:` URL. */
const drawn = (page: Page) =>
  page
    .locator('.tiptap img[src^="blob:"]')
    .evaluateAll(
      (images) =>
        (images as HTMLImageElement[]).filter(
          (img) => img.complete && img.naturalWidth > 0,
        ).length,
    );

test.beforeAll(async ({ baseURL }) => {
  appOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  hocus = await spawnHocus({
    HOCUS_SHARES: "on",
    HOCUS_ASSETS: "on",
    HOCUS_SHARE_ORIGINS: appOrigin,
  });
  httpOrigin = hocus.url.replace(/^ws/, "http");
});

test.afterAll(async () => {
  await hocus.stop();
});

test("a reader sees uploaded images, waits quietly for the rest, and the token stays in the header", async ({
  browser,
}) => {
  const share = await createShare();
  const uploaded = contractImage(301);
  const later = contractImage(302);
  await upload(share, uploaded);

  const owner = await open(browser, `/s/${share.id}#e=${share.e}`);
  await insertImages(owner.page, [hexOf(uploaded), hexOf(later)]);
  await expect.poll(() => drawn(owner.page), { timeout: 20_000 }).toBe(1);

  const reader = await open(browser, `/s/${share.id}#v=${share.v}`);
  await expect.poll(() => drawn(reader.page), { timeout: 20_000 }).toBe(1);
  // Not uploaded yet: a quiet label, not an error.
  const waiting = reader.page.locator(
    '.asset-image-state[data-asset-state="waiting"]',
  );
  await expect(waiting).toHaveAttribute("aria-label", /hasn't been shared yet/);
  await expect(waiting).toContainText("hasn't been shared yet");

  // The bytes arrive: the reader draws it without a reload.
  await upload(share, later);
  await expect.poll(() => drawn(reader.page), { timeout: 20_000 }).toBe(2);
  await expect(waiting).toHaveCount(0);

  // Asset requests carry the view token in Authorization only, and no
  // request or socket of the page has a token in its URL.
  const tokens = [share.authView, share.authEdit];
  for (const { page, requests, sockets } of [owner, reader]) {
    const assets = requests.filter((r) => r.url.includes("/assets/"));
    expect(assets.length).toBeGreaterThan(0);
    for (const request of assets)
      expect(request.auth).toBe(`Bearer ${share.authView}`);
    expect(sockets.length).toBeGreaterThan(0);
    for (const url of [...requests.map((r) => r.url), ...sockets])
      for (const token of tokens) expect(url).not.toContain(token);
    const html = await page.content();
    expect(html).not.toContain(share.authView);
    expect(html).not.toContain(share.authEdit);
  }
  await owner.context.close();
  await reader.context.close();
});

test("an image whose bytes aren't the named image is never drawn", async ({
  browser,
}) => {
  const share = await createShare();
  const real = contractImage(303);
  await upload(share, real);
  const owner = await open(browser, `/s/${share.id}#e=${share.e}`);
  await insertImages(owner.page, [hexOf(real)]);
  await expect.poll(() => drawn(owner.page), { timeout: 20_000 }).toBe(1);
  // A reader whose server answers other bytes for that hash.
  const reader = await browser.newContext();
  const page = await reader.newPage();
  await page.addInitScript((wsUrl) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = wsUrl;
  }, hocus.url);
  await page.route(`${httpOrigin}/api/shares/*/assets/*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(contractImage(999)),
    }),
  );
  await page.goto(`/s/${share.id}#v=${share.v}`);
  await page.getByRole("button", { name: "Continue in browser" }).click();
  const missing = page.locator('.asset-image-state[data-asset-state="error"]');
  await expect(missing).toHaveAttribute("aria-label", /couldn't be verified/, {
    timeout: 20_000,
  });
  expect(await drawn(page)).toBe(0);
  await owner.context.close();
  await reader.close();
});

test("design shots", async ({ browser }) => {
  const dir = process.env.DESIGN_SHOTS;
  test.skip(!dir, "set DESIGN_SHOTS=<dir> to take them");
  const share = await createShare();
  const uploaded = contractImage(311);
  await upload(share, uploaded);
  const owner = await open(browser, `/s/${share.id}#e=${share.e}`);
  await owner.page.locator(".tiptap h1").first().click();
  await owner.page.keyboard.type("Site visit");
  await insertImages(owner.page, [hexOf(uploaded), "e".repeat(64)]);
  await expect.poll(() => drawn(owner.page), { timeout: 20_000 }).toBe(1);
  for (const colorScheme of ["light", "dark"] as const)
    for (const width of [1280, 390]) {
      const reader = await open(browser, `/s/${share.id}#v=${share.v}`, {
        colorScheme,
        viewport: { width, height: width < 400 ? 844 : 900 },
      });
      await expect.poll(() => drawn(reader.page), { timeout: 20_000 }).toBe(1);
      await expect(
        reader.page.locator('.asset-image-state[data-asset-state="waiting"]'),
      ).toBeVisible();
      // The drawn image's loading shell has faded out.
      await expect(
        reader.page.locator('[data-hm-loading="ready"]').first(),
      ).toBeVisible();
      await reader.page.waitForTimeout(400);
      // A view link shows no "can't be saved" notice.
      await expect(reader.page.locator(".document-size-notice")).toHaveCount(0);
      await reader.page.screenshot({
        path: `${dir}/share-view-images-${colorScheme}-${width}.png`,
        fullPage: true,
      });
      await reader.context.close();
    }
  await owner.context.close();
});
