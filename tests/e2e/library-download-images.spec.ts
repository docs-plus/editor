/**
 * Web Download with images (P2.10+; image store spec §5.4): a web library
 * document's pasted image travels in its Download. The `.tinydoc` carries
 * the stored bytes as a `TINYDOC2` asset (the desktop import keeps them,
 * `tests/unit/lib/document-download.test.ts`), and the `.md` carries the
 * image as a data URL. Needs a dev server with `NEXT_PUBLIC_LIBRARY=1`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { decodeTinydoc } from "@/lib/tinydoc/format";

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");

async function pasteImage(page: Page): Promise<void> {
  await editor(page).evaluate(async (target) => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 30;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#37a";
      context.fillRect(0, 0, 40, 30);
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    const data = new DataTransfer();
    if (blob)
      data.items.add(new File([blob], "blue.png", { type: "image/png" }));
    target.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

async function download(page: Page, item: string): Promise<Buffer> {
  const started = page.waitForEvent("download");
  await page.getByRole("button", { name: "More formatting" }).click();
  await page.getByRole("menuitem", { name: "Download" }).click();
  await page.getByRole("menuitem", { name: item }).click();
  const file = await started;
  return readFileSync(await file.path());
}

test("a library document downloads with its image, as .tinydoc and .md", async ({
  page,
}) => {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type("Trip");
  await page.keyboard.press("Enter");
  await pasteImage(page);
  await expect(editor(page).locator("img").first()).toHaveAttribute(
    "src",
    /^blob:/,
    { timeout: 15_000 },
  );
  const ref = await page.evaluate(() => {
    let src = "";
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (node.type.name === "image") src = String(node.attrs.src);
    });
    return src;
  });
  const hex = /^asset:sha256-([0-9a-f]{64})$/.exec(ref)?.[1];
  expect(hex).toBeTruthy();

  const tinydoc = await download(page, "TinyDocy document (.tinydoc)");
  const decoded = decodeTinydoc(new Uint8Array(tinydoc));
  if (!decoded.ok) throw new Error(decoded.error);
  const assets = decoded.file.header.assets;
  if (assets === "external") throw new Error("external");
  expect(assets).toEqual([
    {
      hash: `sha256-${hex}`,
      mime: "image/png",
      size: decoded.file.assetBytes.length,
    },
  ]);
  expect(
    createHash("sha256").update(decoded.file.assetBytes).digest("hex"),
  ).toBe(hex);

  const markdown = (await download(page, "Markdown (.md)")).toString("utf8");
  expect(markdown).toContain(
    `](data:image/png;base64,${Buffer.from(decoded.file.assetBytes).toString("base64")})`,
  );
  expect(markdown).not.toContain("asset:");
});
