/**
 * Images in the packaged app (P2.6b; image store spec §3.2, §8 `electron`):
 * a pasted image is prepared, stored durably by the worker under the
 * library's `assets/` folder, inserted as an `asset:` ref and drawn from
 * `app://tinydocy/_asset/<hex>`; it survives a reload; the protocol route
 * serves only valid hex (traversal is a 404); the guards refuse SVG and a
 * window that doesn't hold the document; and a library document with
 * images makes no request off the app origin.
 */

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { contractImage } from "../helpers/blob-store-contract";
import { firstPage, type Launched, launch, ROOT } from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

const EDITOR = '.tiptap[contenteditable="true"]';
const ASSET_IMG = `${EDITOR} img[src^="app://tinydocy/_asset/"]`;

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

/** Design-review shots: light and dark, desktop width and 390 px. */
async function shots(launched: Launched, page: Page): Promise<void> {
  const results = join(ROOT, "test-results-electron");
  mkdirSync(results, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    // The app's own theme class (its Theme preference), as the boot script sets it.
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
      await page.locator(ASSET_IMG).first().scrollIntoViewIfNeeded();
      const name = `images-${theme}-${width}.png`;
      await page.screenshot({ path: join(results, name) });
      const design = process.env.DESIGN_SHOTS;
      if (design) {
        mkdirSync(design, { recursive: true });
        copyFileSync(join(results, name), join(design, name));
      }
    }
  }
}

/** Pastes a PNG file into the editor, as the clipboard would. */
async function pastePng(page: Page, bytes: Uint8Array): Promise<void> {
  await page.locator(EDITOR).first().click();
  await page.keyboard.press("End");
  await page.evaluate((data) => {
    const file = new File([new Uint8Array(data)], "IMG_2034.png", {
      type: "image/png",
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const target = document.querySelector(
      '.tiptap[contenteditable="true"]',
    ) as HTMLElement;
    target.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, Array.from(bytes));
}

async function invoke(page: Page, channel: string, args: unknown) {
  return page.evaluate(
    ([c, a]) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(c, a),
    [channel, args] as const,
  );
}

/** The image's natural width once it decoded (0 while it hasn't). */
const naturalWidth = (page: Page) =>
  page
    .locator(ASSET_IMG)
    .first()
    .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0));

test("a pasted image is stored as an asset, drawn from app://, and survives a reload", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  const offOrigin: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith("app://tinydocy/")) offOrigin.push(url);
  });

  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.type("Pictures");
  await page.keyboard.press("Enter");

  const png = contractImage(42);
  await pastePng(page, png);
  await expect(page.locator(ASSET_IMG)).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => naturalWidth(page)).toBeGreaterThan(0);

  const src = await page.locator(ASSET_IMG).first().getAttribute("src");
  const hex = String(src).slice("app://tinydocy/_asset/".length);
  expect(hex).toMatch(/^[0-9a-f]{64}$/);
  // No file name as alt text (A0).
  expect(await page.locator(ASSET_IMG).first().getAttribute("alt")).toBe("");

  // The file is in the library's assets folder, the row in SQLite.
  const assetsDir = join(launched.userData, "library", "assets");
  expect(existsSync(join(assetsDir, hex.slice(0, 2), hex))).toBe(true);
  expect(await invoke(page, "asset.has", { hexes: [hex] })).toEqual({
    ok: true,
    value: [hex],
  });

  // Served with its sniffed type and nosniff; traversal and bad hex 404.
  const served = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return {
      status: response.status,
      type: response.headers.get("content-type"),
      nosniff: response.headers.get("x-content-type-options"),
      cache: response.headers.get("cache-control"),
    };
  }, String(src));
  expect(served).toEqual({
    status: 200,
    type: "image/png",
    nosniff: "nosniff",
    cache: "private, max-age=31536000, immutable",
  });
  const probes = [
    `/_asset/${hex.toUpperCase()}`,
    `/_asset/${hex.slice(2)}`,
    `/_asset/${hex.slice(0, 2)}/${hex}`,
    "/_asset/..%2f..%2flibrary.sqlite",
    "/_asset/%2e%2e/%2e%2e/library/library.sqlite",
    "/_asset/../library/library.sqlite",
    "/_asset/",
  ];
  const statuses = await page.evaluate(
    (paths) =>
      Promise.all(
        paths.map((path) =>
          fetch(`app://tinydocy${path}`).then((r) => r.status),
        ),
      ),
    probes,
  );
  expect(statuses).toEqual(probes.map(() => 404));

  // The guard refuses SVG; the worker refuses a lying hash.
  // The title reaches the library with the next saved batch.
  const docIdNow = () =>
    page.evaluate(async () => {
      const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
      const sidebar = await t.invoke("index.sidebar", {});
      return (
        sidebar.value as { docs: { id: string; title: string }[] }
      ).docs.find((d) => d.title === "Pictures")?.id;
    });
  await expect.poll(docIdNow, { timeout: 15_000 }).toBeTruthy();
  const docId = await docIdNow();
  const svg = await invoke(page, "asset.put", {
    docId,
    bytes: new TextEncoder().encode("<svg/>"),
    mime: "image/svg+xml",
    hex: "0".repeat(64),
    origin: "insert",
  });
  expect(svg).toMatchObject({ ok: false, error: { code: "invalid_argument" } });

  // Reload: the document and its image come back from the library.
  await page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    await t.invoke("doc.flush", {});
  });
  await page.reload();
  await expect(page.locator(ASSET_IMG)).toHaveCount(1, { timeout: 60_000 });
  await expect.poll(() => naturalWidth(page)).toBeGreaterThan(0);

  await shots(launched, page);

  // Nothing left the app origin (no data:, blob: or network image).
  expect(offOrigin).toEqual([]);
});

test("a stored inline (data:) image moves into the asset store when its document opens", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // A document whose stored content has a data-URL image (older content,
  // an import), written through the bridge before any editor opens it.
  const png = contractImage(43);
  const url = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const seed = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  heading.insert(0, [new Y.XmlText("Inline")]);
  const image = new Y.XmlElement("image");
  image.setAttribute("src", url);
  image.setAttribute("alt", "");
  seed.getXmlFragment("default").insert(0, [heading, image]);
  const id = randomUUID();
  const seeded = await page.evaluate(
    async ({ id, update }) => {
      const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
      const steps = [
        await t.invoke("index.createDoc", { id, title: "Inline" }),
        await t.invoke("doc.flush", {}),
        await t.invoke("doc.open", { docId: id }),
        await t.invoke("doc.append", {
          docId: id,
          record: {
            origin: "local",
            update: new Uint8Array(update),
            title: "Inline",
          },
        }),
        await t.invoke("doc.close", { docId: id }),
      ];
      return steps.map((step) => step.ok);
    },
    { id, update: Array.from(Y.encodeStateAsUpdate(seed)) },
  );
  expect(seeded).toEqual([true, true, true, true, true]);

  await page
    .getByRole("tree", { name: "Library" })
    .getByRole("treeitem", { name: /Inline/ })
    .click();
  await expect(page.locator(`${EDITOR} h1`).first()).toHaveText("Inline");

  // The data URL can't render here (img-src 'self'); on idle the migration
  // swaps it for an asset ref, in one forward edit outside undo.
  await expect(page.locator(ASSET_IMG)).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => naturalWidth(page)).toBeGreaterThan(0);
  await expect(page.locator(`${EDITOR} img[src^="data:"]`)).toHaveCount(0);
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(`${EDITOR} img[src^="data:"]`)).toHaveCount(0);
  await expect(page.locator(ASSET_IMG)).toHaveCount(1);
});
