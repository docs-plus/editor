/**
 * Images in single-document exports, and Send a Copy (P2.8+; image store
 * spec §5.4, details spec §8.1), in the packaged app. A pasted image is
 * stored as an asset; ⋯ › Send a Copy ▸ then:
 *
 * - Markdown writes `<name>.md` and `<name>-images/1-<hex8>.png`, the
 *   stored bytes, linked relatively;
 * - Web Page writes one `.html` with the image as a data URL;
 * - TinyDocy Document writes `TINYDOC2` with the asset, which imports back
 *   (Open as Separate Copy) as a new document showing the same image;
 * - Copy as Markdown puts the body on the clipboard, `asset:` ref kept.
 *
 * Native dialogs are stubbed in main, as in `file-ops.spec.ts`.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { contractImage } from "../helpers/blob-store-contract";
import { firstPage, type Launched, launch, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const ASSET_IMG = `${EDITOR} img[src^="app://tinydocy/_asset/"]`;
const RESULTS = join(ROOT, "test-results-electron");

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

function stubSave(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath,
    })) as typeof dialog.showSaveDialog;
  }, path);
}

function stubOpen(app: ElectronApplication, paths: string[]) {
  return app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: picked,
    })) as typeof dialog.showOpenDialog;
  }, paths);
}

/** The backup question: Open as Separate Copy. */
function stubSeparateCopy(app: ElectronApplication) {
  return app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({
      response: 1,
      checkboxChecked: false,
    })) as typeof dialog.showMessageBox;
  });
}

async function pastePng(page: Page, bytes: Uint8Array): Promise<void> {
  await page.locator(EDITOR).first().click();
  await page.keyboard.press("End");
  await page.evaluate((data) => {
    const file = new File([new Uint8Array(data)], "photo.png", {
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

async function sendCopy(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "More formatting" }).click();
  await page.getByRole("menuitem", { name: "Send a Copy" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function shots(launched: Launched, page: Page): Promise<void> {
  const { app } = launched;
  mkdirSync(RESULTS, { recursive: true });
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
      // The toolbar re-lays out for the new width before it is stable.
      await page.waitForTimeout(600);
      if (width === 1280) {
        await page.getByRole("button", { name: "More formatting" }).click();
        await page.getByRole("menuitem", { name: "Send a Copy" }).click();
      } else {
        // A narrow window has the phone bar: Send a copy is in Text format.
        await page.getByRole("button", { name: "Text format" }).click();
        await page
          .getByRole("button", { name: "Markdown (.md)…" })
          .scrollIntoViewIfNeeded();
      }
      await expect(
        page.getByText("A copy won't get your later changes."),
      ).toBeVisible();
      const name = `send-copy-${theme}-${width}.png`;
      await page.screenshot({ path: join(RESULTS, name) });
      const design = process.env.DESIGN_SHOTS;
      if (design) {
        mkdirSync(design, { recursive: true });
        copyFileSync(join(RESULTS, name), join(design, name));
      }
      if (width === 390 && theme === "light") {
        // The sheet's rows send the same requests as ⋯'s submenu.
        await app.evaluate(({ clipboard }) => clipboard.clear());
        await page.getByRole("button", { name: "Copy as Markdown" }).click();
        await expect
          .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
          .toContain("asset:sha256-");
      }
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await launched.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820),
  );
}

test("Send a Copy exports Markdown, HTML and .tinydoc with the images, and the .tinydoc imports back", async () => {
  current = await launch();
  const launched = current;
  const { app } = launched;
  const page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Trip");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  // The library's title (the export's name) follows the heading.
  await expect(page.getByRole("tree", { name: "Library" })).toContainText(
    "Trip",
    { timeout: 15_000 },
  );

  const png = contractImage(7);
  await pastePng(page, png);
  await expect(page.locator(ASSET_IMG)).toHaveCount(1, { timeout: 30_000 });
  const src = String(await page.locator(ASSET_IMG).first().getAttribute("src"));
  const hex = src.slice("app://tinydocy/_asset/".length);
  const stored = readFileSync(
    join(launched.userData, "library", "assets", hex.slice(0, 2), hex),
  );
  expect(createHash("sha256").update(stored).digest("hex")).toBe(hex);

  const dir = mkdtempSync(join(tmpdir(), "tinydocy-export-"));

  // Markdown: the file and its image folder.
  await stubSave(app, join(dir, "Trip.md"));
  await sendCopy(page, "Markdown (.md)…");
  await expect(page.getByText("Exported “Trip.md”.").first()).toBeVisible({
    timeout: 15_000,
  });
  const file = `1-${hex.slice(0, 8)}.png`;
  expect(readFileSync(join(dir, "Trip.md"), "utf8")).toContain(
    `](Trip-images/${file})`,
  );
  expect(readFileSync(join(dir, "Trip-images", file))).toEqual(stored);

  // Web page: one file, the image inline.
  await stubSave(app, join(dir, "Trip.html"));
  await sendCopy(page, "Web Page (.html)…");
  await expect(page.getByText("Exported “Trip.html”.").first()).toBeVisible({
    timeout: 15_000,
  });
  const html = readFileSync(join(dir, "Trip.html"), "utf8");
  expect(html).toContain(
    `src="data:image/png;base64,${stored.toString("base64")}"`,
  );
  expect(html).not.toContain("asset:");
  expect(existsSync(join(dir, "Trip-images", "Trip.html"))).toBe(false);

  // Copy as Markdown: the body, the ref kept.
  await sendCopy(page, "Copy as Markdown");
  await expect(page.getByText("Copied as Markdown.").first()).toBeVisible();
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied).toContain(`asset:sha256-${hex}`);

  // TinyDocy document: the asset travels, and imports back.
  const tinydoc = join(dir, "Trip.tinydoc");
  await stubSave(app, tinydoc);
  await sendCopy(page, "TinyDocy Document (.tinydoc)…");
  await expect(page.getByText("Exported “Trip.tinydoc”.").first()).toBeVisible({
    timeout: 15_000,
  });
  expect(readFileSync(tinydoc).subarray(0, 8).toString()).toBe("TINYDOC2");

  await stubSeparateCopy(app);
  await stubOpen(app, [tinydoc]);
  await page
    .getByRole("navigation", { name: "Files" })
    .getByRole("button", { name: "Import…" })
    .click();
  // The imported copy opens in this window with the same image.
  await expect(page.getByText(/Imported “Trip\.tinydoc”/).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator(ASSET_IMG)).toHaveCount(1, { timeout: 15_000 });
  expect(await page.locator(ASSET_IMG).first().getAttribute("src")).toBe(src);
  await expect
    .poll(() =>
      page
        .locator(ASSET_IMG)
        .first()
        .evaluate((img: HTMLImageElement) =>
          img.complete ? img.naturalWidth : 0,
        ),
    )
    .toBeGreaterThan(0);

  // Print or Save as PDF (P2.9b+): the dialog opens only once every
  // image has its pixels. A recorder stands in for the OS dialog.
  await page.evaluate(() => {
    const target = window as unknown as { __prints: number[] };
    target.__prints = [];
    window.print = () => {
      const images = [
        ...document.querySelectorAll<HTMLImageElement>(".tiptap img"),
      ];
      target.__prints.push(
        images.filter((img) => img.complete && img.naturalWidth > 0).length,
      );
    };
  });
  await sendCopy(page, "Print or Save as PDF…");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __prints: number[] }).__prints,
      ),
    )
    .toEqual([1]);

  await shots(launched, page);
});
