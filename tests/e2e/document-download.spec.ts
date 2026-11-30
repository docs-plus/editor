import { readFile } from "node:fs/promises";

import { type Download, expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertImportFile } from "@/lib/import/single-file";
import { decodeTinydoc } from "@/lib/tinydoc/format";

import { expectNoSeriousA11yViolations } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";

/*
 * Web Download (P2.10): ⋯ › Document › Download ▸ saves the open document
 * as a `.tinydoc` or `.md`, made in the page. A downloaded `.tinydoc` goes
 * through the shared codec (seam S8) and the desktop's single-file import
 * (P2.8b) back to the same document.
 *
 * `P210_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.P210_SHOTS_DIR;
const PHONE = { width: 390, height: 844 };

const text = (value: string) => [{ type: "text", text: value }];
const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: text("Q4: plan/notes") },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Some " },
        { type: "text", text: "bold", marks: [{ type: "bold" }] },
        { type: "text", text: " text." },
      ],
    },
    { type: "heading", attrs: { level: 2 }, content: text("Section") },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [{ type: "paragraph", content: text("one") }],
        },
      ],
    },
  ],
};

async function open(page: Page, { dark = false }: { dark?: boolean } = {}) {
  await page.addInitScript((dark) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
  }, dark);
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  await page.locator(".tiptap").click();
  return editor;
}

const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');
const moreMenu = (page: Page) =>
  page.getByRole("menu", { name: "More formatting" });
const pill = (page: Page) => page.locator("[data-status-pill]");

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function openDownloads(page: Page) {
  await row(page).getByRole("button", { name: "More formatting" }).click();
  const document = moreMenu(page).getByRole("group", { name: "Document" });
  await document.getByRole("menuitem", { name: "Download" }).click();
  const menu = page.getByRole("menu", { name: "Download" });
  await expect(menu).toBeVisible();
  await menu.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
  return menu;
}

const bytes = async (download: Download) =>
  new Uint8Array(await readFile(await download.path()));

/** The editor's document as the headless schema reads it. */
const editorJSON = (page: Page) =>
  page.evaluate(() => window.__tiptap_editor?.getJSON());

test.describe("⋯ › Document › Download", () => {
  for (const dark of [false, true]) {
    test(`a .tinydoc reads back to the same document (${dark ? "dark" : "light"})`, async ({
      page,
    }) => {
      await open(page, { dark });
      const menu = await openDownloads(page);
      await expect(menu.getByRole("menuitem")).toHaveText([
        "TinyDocy document (.tinydoc)",
        "Markdown (.md)",
      ]);
      await shot(page, `more-download-${dark ? "dark" : "light"}`);
      await expectNoSeriousA11yViolations(page, ['[role="menu"]']);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        menu.getByRole("menuitem", { name: /\.tinydoc/ }).click(),
      ]);
      // The title, cleaned by the filename rule.
      expect(download.suggestedFilename()).toBe("Q4 plan notes.tinydoc");
      await expect(pill(page)).toContainText(
        "Downloaded “Q4 plan notes.tinydoc”.",
      );
      await expect(page.locator(".tiptap")).toBeFocused();

      const file = await bytes(download);
      expect(new TextDecoder().decode(file.subarray(0, 8))).toBe("TINYDOC2");
      const decoded = decodeTinydoc(file);
      if (!decoded.ok) throw new Error(decoded.error);
      expect(decoded.file.header).toMatchObject({
        v: 2,
        minReader: 2,
        enc: null,
      });
      const copy = new Y.Doc();
      Y.applyUpdate(copy, decoded.file.state);
      expect(yDocToJSON(copy)).toEqual(await editorJSON(page));
      // The desktop's single-file import accepts it as it is.
      const imported = convertImportFile(download.suggestedFilename(), file);
      if (!imported.ok) throw new Error(imported.failure);
      expect(imported.file.title).toBe("Q4: plan/notes");
    });
  }

  test("a .md holds the Markdown export", async ({ page }) => {
    await open(page);
    const menu = await openDownloads(page);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      menu.getByRole("menuitem", { name: /\.md/ }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("Q4 plan notes.md");
    expect(new TextDecoder().decode(await bytes(download))).toBe(
      '---\ntitle: "Q4: plan/notes"\ntags: []\n---\n\n# Q4: plan/notes\n\nSome **bold** text.\n\n## Section\n\n- one\n',
    );
  });

  test("works offline once ⋯ has opened (the chunk is prefetched)", async ({
    page,
    context,
  }) => {
    await open(page);
    // Download's own chunk: the one that writes the pill's message.
    const prefetched = page.waitForResponse(
      async (response) =>
        response.url().includes("/_next/static/") &&
        response.request().resourceType() === "script" &&
        (await response.text()).includes("Downloaded “"),
    );
    await row(page).getByRole("button", { name: "More formatting" }).click();
    await expect(moreMenu(page)).toBeVisible();
    await prefetched;
    await page.keyboard.press("Escape");
    await expect(moreMenu(page)).toBeHidden();
    await context.setOffline(true);
    try {
      const menu = await openDownloads(page);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        menu.getByRole("menuitem", { name: /\.md/ }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("Q4 plan notes.md");
      await expect(pill(page)).toContainText("Downloaded");
    } finally {
      await context.setOffline(false);
    }
  });

  test("the palette downloads both, and works in a read-only document", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => window.__tiptap_editor?.setEditable(false));
    for (const [query, name] of [
      ["download markdown", "Q4 plan notes.md"],
      ["download tinydocy", "Q4 plan notes.tinydoc"],
    ]) {
      await page.locator(".tiptap").focus();
      await page.keyboard.press("Alt+/");
      await expect(
        page.locator("[data-command-palette]").getByRole("combobox"),
      ).toBeFocused();
      await page.keyboard.type(query);
      await expect(
        page.getByRole("option", { name: /^Download \./ }).first(),
      ).toBeVisible();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.keyboard.press("Enter"),
      ]);
      expect(download.suggestedFilename()).toBe(name);
    }
  });
});

test.describe("phone: the Aa sheet", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  for (const dark of [false, true]) {
    test(`Document downloads both formats (${dark ? "dark" : "light"})`, async ({
      page,
    }) => {
      await open(page, { dark });
      const bar = page.getByRole("toolbar", { name: "Formatting" });
      await bar.getByRole("button", { name: "Text format" }).tap();
      const sheet = page.getByRole("dialog", { name: "Text format" });
      const document = sheet.getByRole("region", { name: "Document" });
      await document.scrollIntoViewIfNeeded();
      await sheet.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      await shot(page, `phone-document-${dark ? "dark" : "light"}`);
      const button = document.getByRole("button", {
        name: "Download .tinydoc",
      });
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        button.tap(),
      ]);
      await expect(sheet).toBeHidden();
      expect(download.suggestedFilename()).toBe("Q4 plan notes.tinydoc");
      expect(decodeTinydoc(await bytes(download)).ok).toBe(true);
    });
  }
});
