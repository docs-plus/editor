/**
 * P4.4d end to end, against Hocus with `HOCUS_SHARES=on` and
 * `HOCUS_ASSETS=on` (the P4.4d-1 server) on `E2E_HOCUS_PORT`:
 * - the consent sheet's pre-check counts and sizes the images, and the
 *   chip shows "Uploading images: n of m" while they go up first;
 * - the server holds every image when the link appears;
 * - a joiner downloads them through main and draws them from `app://`;
 * - an image the owner adds while live whose upload fails shows the
 *   joiner "hasn't been shared yet", and arrives once a later reconcile
 *   uploads it (`asset_available`);
 * - over the server's image count, the sheet refuses the share with the
 *   reason and nothing is published.
 * Main's native message boxes are stubbed; `net.fetch` is wrapped in main
 * to slow or refuse uploads.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";

import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocusAt,
} from "@/tests/helpers/spawn-hocus";

import {
  firstPage,
  HOCUS_PORT,
  type Launched,
  launch,
  newUserData,
  ROOT,
} from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const ASSET_IMG = `${EDITOR} img[src^="app://tinydocy/_asset/"]`;
const RESULTS = join(ROOT, "test-results-electron");
const ENV = {
  TINYDOCY_SHARING: "1",
  TINYDOCY_TEST_SECRETS: "1",
  TINYDOCY_SHARE_LINK_HOST: "tiny.docs.plus",
};

const running: Launched[] = [];
let hocus: SpawnedHocus | null = null;
let dbPath = "";

async function startHocus(env: Record<string, string> = {}) {
  await hocus?.stop();
  dbPath = createTempDbPath();
  hocus = await spawnHocusAt(Number(HOCUS_PORT), {
    HOCUS_SHARES: "on",
    HOCUS_ASSETS: "on",
    DB_PATH: dbPath,
    ...env,
  });
}

test.afterAll(async () => {
  await hocus?.stop();
});
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) {
    for (const launched of running)
      console.log(launched.stdout.slice(-40).join("\n"));
    console.log(hocus?.logs().slice(-4000));
  }
  for (const launched of running.splice(0))
    if (!launched.hasExited())
      await launched.app.close().catch(() => undefined);
});

async function start(): Promise<Launched> {
  const launched = await launch({ userData: newUserData(), env: ENV });
  running.push(launched);
  return launched;
}

/** Saves a design-review shot, and copies it to `DESIGN_SHOTS` when set. */
async function shot(page: Page, name: string) {
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path: join(RESULTS, name) });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(join(RESULTS, name), join(design, name));
  }
}

const setDark = (page: Page, dark: boolean) =>
  page.evaluate(
    (on) => document.documentElement.classList.toggle("dark", on),
    dark,
  );

/**
 * Pastes a PNG into the editor, as the clipboard would: a real one drawn
 * in the page, with a colour of its own (stripping metadata would make
 * images that differ only there the same image).
 */
async function pastePng(page: Page, seed: number): Promise<void> {
  // A new paragraph under the title, never over a selected image. The
  // caret moves by keyboard: clicks at one spot within 500 ms of each
  // other are a triple click to ProseMirror (it counts them itself), which
  // selects the title, and Enter would then replace it.
  // The caret goes to the title's end through the editor: clicks at one
  // spot within 500 ms are a triple click to ProseMirror (it selects the
  // title, and Enter replaces it), and from a just-pasted, selected image
  // the caret keys move around the image rather than to the title.
  await page.evaluate((selector) => {
    const root = document.querySelector(selector) as unknown as {
      editor: {
        state: { doc: { firstChild: { nodeSize: number } | null } };
        commands: { focus(position: number): boolean };
      };
    };
    const title = root.editor.state.doc.firstChild;
    if (title) root.editor.commands.focus(title.nodeSize - 1);
  }, EDITOR);
  await expect
    .poll(() =>
      page.evaluate((selector) => {
        type Pos = {
          depth: number;
          index(depth: number): number;
          parentOffset: number;
          parent: { type: { name: string }; content: { size: number } };
        };
        const root = document.querySelector(selector) as unknown as {
          editor: {
            state: { selection: { empty: boolean; $from: Pos } };
            view: { hasFocus(): boolean };
          };
        };
        const { empty, $from } = root.editor.state.selection;
        // Collapsed at the end of the first block, the title, and the
        // editor focused: Tiptap focuses a frame after the selection moves,
        // and Enter before then goes to whatever had focus (the chip,
        // after its popover closed on Escape, which then opens it again).
        return (
          root.editor.view.hasFocus() &&
          empty &&
          $from.depth === 1 &&
          $from.index(0) === 0 &&
          $from.parent.type.name === "heading" &&
          $from.parentOffset === $from.parent.content.size
        );
      }, EDITOR),
    )
    .toBe(true);
  await page.keyboard.press("Enter");
  await page.evaluate(
    async ([hue, selector]) => {
      const canvas = new OffscreenCanvas(160, 90);
      const context = canvas.getContext(
        "2d",
      ) as OffscreenCanvasRenderingContext2D;
      context.fillStyle = `hsl(${hue} 70% 55%)`;
      context.fillRect(0, 0, 160, 90);
      context.fillStyle = `hsl(${(hue + 180) % 360} 70% 35%)`;
      context.fillRect(20, 20, 60, 50);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const file = new File([blob], "photo.png", { type: "image/png" });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      document.querySelector<HTMLElement>(selector)?.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    [(seed * 47) % 360, EDITOR] as const,
  );
}

/** Types the title into the new document's empty heading. */
async function typeTitle(page: Page, title: string) {
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.type(title);
}

/** How many images are drawn and decoded. */
const drawn = (page: Page) =>
  page
    .locator(ASSET_IMG)
    .evaluateAll(
      (images) =>
        (images as HTMLImageElement[]).filter(
          (img) => img.complete && img.naturalWidth > 0,
        ).length,
    );

/** The share's images as Hocus stored them. */
function serverAssets(): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db.query("SELECT COUNT(*) AS n FROM share_assets").get() as { n: number }
    ).n;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

/**
 * Wraps main's `net.fetch` for asset PUTs: `delayMs` slows each one, and
 * `refuse` answers 503 `assets_disabled` without sending it.
 */
async function wrapUploads(
  app: ElectronApplication,
  options: { delayMs?: number; refuse?: boolean },
) {
  await app.evaluate(({ net }, { delayMs, refuse }) => {
    const holder = globalThis as { __realFetch?: typeof net.fetch };
    holder.__realFetch ??= net.fetch.bind(net);
    const real = holder.__realFetch;
    net.fetch = (async (input: string, init?: RequestInit) => {
      if (init?.method === "PUT" && String(input).includes("/assets/")) {
        if (refuse)
          return new Response(JSON.stringify({ error: "assets_disabled" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      }
      return real(input, init);
    }) as typeof net.fetch;
  }, options);
}

async function stubPrompts(app: ElectronApplication) {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({
      response: 0,
      checkboxChecked: false,
    })) as unknown as typeof dialog.showMessageBox;
  });
}

async function copyLink(page: Page, app: ElectronApplication) {
  const chip = page.locator(".dk-chip");
  await chip.click();
  const popover = page.getByRole("dialog", { name: "Sharing" });
  await popover.getByRole("button", { name: "Copy link" }).click();
  await expect(popover.getByRole("status")).toContainText("Link copied");
  await page.keyboard.press("Escape");
  return app.evaluate(({ clipboard }) => clipboard.readText());
}

test("images go up first with progress, a joiner gets them, and a late one arrives once uploaded", async () => {
  await startHocus();
  const owner = await start();
  const page = await firstPage(owner.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await typeTitle(page, "Site photos");
  await pastePng(page, 101);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(1);
  await pastePng(page, 102);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(2);
  await expect(page.locator(`${EDITOR} h1`).first()).toHaveText("Site photos");

  // The pre-check sheet: the images and their size.
  const consentOpened = owner.app.waitForEvent("window", {
    predicate: (p) => p.url().includes("/consent"),
  });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const consent = await consentOpened;
  const images = consent.getByRole("group", { name: "Images" });
  await expect(images).toContainText("2 images");
  await expect(images).toContainText("upload before the link appears");
  await consent.getByLabel("Your name").fill("Ana Lima");
  for (const dark of [false, true]) {
    await setDark(consent, dark);
    await shot(consent, `share-images-consent-${dark ? "dark" : "light"}.png`);
  }
  await setDark(consent, false);

  // Slow uploads, so the progress shows.
  await wrapUploads(owner.app, { delayMs: 1_500 });
  await consent.getByRole("button", { name: "Share live" }).click();
  const chip = page.locator(".dk-chip");
  await expect(chip).toContainText("/2", { timeout: 15_000 });
  await chip.click();
  const popover = page.getByRole("dialog", { name: "Sharing" });
  await expect(popover).toContainText(/Uploading images: \d of 2/);
  for (const dark of [false, true]) {
    await setDark(page, dark);
    await shot(page, `share-images-progress-${dark ? "dark" : "light"}.png`);
  }
  await setDark(page, false);
  await page.keyboard.press("Escape");
  await expect(chip).toHaveText("Live", { timeout: 30_000 });
  // Every image was on the server before the link existed.
  expect(serverAssets()).toBe(2);
  const link = await copyLink(page, owner.app);

  // A joiner downloads them through main.
  const guest = await start();
  const guestPage = await firstPage(guest.app);
  await guestPage.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await stubPrompts(guest.app);
  await guest.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("openLink")?.click();
  });
  const dialog = guestPage.getByRole("dialog", { name: "Open Link" });
  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect(guestPage.locator(".dk-chip")).toHaveText("Live", {
    timeout: 30_000,
  });
  await expect.poll(() => drawn(guestPage), { timeout: 30_000 }).toBe(2);
  await expect(guestPage.locator(`${EDITOR} h1`).first()).toHaveText(
    "Site photos",
  );
  await shot(guestPage, "share-images-joiner-light.png");

  // An image whose upload fails: the joiner is told it isn't shared yet.
  await wrapUploads(owner.app, { refuse: true });
  await pastePng(page, 103);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(3);
  const placeholder = guestPage.locator(".asset-image-state").first();
  await expect(placeholder).toHaveAttribute(
    "aria-label",
    /hasn't been shared yet/,
    { timeout: 30_000 },
  );
  for (const width of [1280, 390])
    for (const dark of [false, true]) {
      await guest.app.evaluate(({ BrowserWindow }, w) => {
        const window = BrowserWindow.getAllWindows()[0];
        window?.setMinimumSize(320, 400);
        window?.setContentSize(w, 820);
      }, width);
      await setDark(guestPage, dark);
      await placeholder.scrollIntoViewIfNeeded();
      await shot(
        guestPage,
        `share-images-not-shared-${dark ? "dark" : "light"}${width === 390 ? "-390" : ""}.png`,
      );
    }
  await setDark(guestPage, false);
  // The owner hears about it in the chip.
  await page.locator(".dk-chip").click();
  await expect(page.getByRole("dialog", { name: "Sharing" })).toContainText(
    "isn't taking new images",
    { timeout: 15_000 },
  );
  await page.keyboard.press("Escape");

  // Uploads work again; the next image edit reconciles both.
  await wrapUploads(owner.app, {});
  await pastePng(page, 104);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(4);
  await expect.poll(() => serverAssets(), { timeout: 30_000 }).toBe(4);
  await expect.poll(() => drawn(guestPage), { timeout: 45_000 }).toBe(4);
  expect(serverAssets()).toBe(4);
});

test("over the server's image count, the sheet refuses and nothing is published", async () => {
  await startHocus({ MAX_SHARE_ASSETS: "1" });
  const owner = await start();
  const page = await firstPage(owner.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await typeTitle(page, "Too many");
  await pastePng(page, 201);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(1);
  await pastePng(page, 202);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe(2);
  const consentOpened = owner.app.waitForEvent("window", {
    predicate: (p) => p.url().includes("/consent"),
  });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const consent = await consentOpened;
  await expect(consent.getByRole("group", { name: "Images" })).toContainText(
    "over the limit of 1 for live documents",
  );
  await expect(
    consent.getByRole("button", { name: "Share live" }),
  ).toBeDisabled();
  await shot(consent, "share-images-consent-over-light.png");
  await consent.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".dk-chip")).toHaveText("Local");
  expect(serverAssets()).toBe(0);
});
