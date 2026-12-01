import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

/**
 * Print loads every image first (P2.9b+; image store spec §5.4): an image
 * far down the document (in a `content-visibility` block the screen never
 * drew) from a slow server is loaded and decoded before the print dialog
 * opens, from Print… and from ⌘P / Ctrl+P. `window.print` is replaced by
 * a recorder that notes, at the moment it runs, whether every image had
 * its pixels.
 */
const IMAGE_URL = "https://images.example.test/slow.png";
/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const text = (value: string) => [{ type: "text", text: value }];

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: text("Long notes") },
    ...Array.from({ length: 80 }, (_, i) => ({
      type: "paragraph",
      content: text(
        `Paragraph ${i + 1} fills the page so the image is far down.`,
      ),
    })),
    { type: "image", attrs: { src: IMAGE_URL, alt: "Slow image" } },
    { type: "paragraph", content: text("The end.") },
  ],
};

type PrintRecord = { images: number; ready: number };

async function open(page: Page) {
  await page.route(IMAGE_URL, async (route) => {
    await new Promise((done) => setTimeout(done, 1_500));
    await route.fulfill({ contentType: "image/png", body: PNG });
  });
  await page.addInitScript(() => {
    const target = window as unknown as { __prints: PrintRecord[] };
    target.__prints = [];
    window.print = () => {
      const images = [
        ...document.querySelectorAll<HTMLImageElement>(".tiptap img"),
      ];
      target.__prints.push({
        images: images.length,
        ready: images.filter((img) => img.complete && img.naturalWidth > 0)
          .length,
      });
    };
  });
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
  await page.locator(".tiptap p").first().click();
}

const prints = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __prints: PrintRecord[] }).__prints,
  );

test.describe("print waits for images", () => {
  test("⌘P / Ctrl+P prints once the far, slow image has loaded", async ({
    page,
  }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+p");
    await expect
      .poll(() => prints(page), { timeout: 15_000 })
      .toEqual([{ images: 1, ready: 1 }]);
  });

  test("Print… prints once the image has loaded", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "More formatting" }).click();
    await page.getByRole("menuitem", { name: "Print…" }).click();
    await expect
      .poll(() => prints(page), { timeout: 15_000 })
      .toEqual([{ images: 1, ready: 1 }]);
  });
});
