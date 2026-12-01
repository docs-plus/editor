/**
 * Import into My documents (web library §6.4, W7): a Markdown file from
 * the first run, an Export all zip into a fresh browser, a backup of a
 * document already here (Keep as separate copy, and Restore this version,
 * which undo takes back), and a hostile zip refused with details. Needs a
 * dev server with `NEXT_PUBLIC_LIBRARY=1`; each test starts empty.
 */
import { readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";
import { strToU8, Zip, ZipPassThrough } from "fflate";

import { readZipEntries } from "../../lib/archive/zip";

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const row = (page: Page, title: string) =>
  page
    .getByRole("tree", { name: "Library" })
    .getByRole("treeitem", { name: title, exact: true });
const dialog = (page: Page) => page.getByTestId("import-dialog");

async function openLibrary(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "showSaveFilePicker");
  });
  await page.goto("/library");
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
}

async function newDocument(page: Page, title: string, body: string) {
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type(body);
  await expect(row(page, title)).toBeVisible();
}

async function exportAll(page: Page): Promise<Uint8Array> {
  await page.getByTestId("browser-chip").click();
  const download = page.waitForEvent("download");
  await page
    .locator(".lw-storage-card")
    .getByRole("button", { name: "Export all…" })
    .first()
    .click();
  const file = await download;
  await expect(page.locator('[data-export="done"]')).toBeVisible();
  return new Uint8Array(await readFile((await file.path()) as string));
}

async function importFiles(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  await page.getByTestId("browser-chip").click();
  await page
    .locator(".lw-storage-card")
    .getByRole("button", { name: "Import…" })
    .click();
  await dialog(page).getByTestId("import-files").setInputFiles(files);
}

test.describe("library import", () => {
  test("imports a Markdown file from the first run and opens it", async ({
    page,
  }) => {
    await openLibrary(page);
    await page.getByRole("button", { name: "Import…" }).click();
    await dialog(page)
      .getByTestId("import-files")
      .setInputFiles({
        name: "plan.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "---\ntags:\n  - work\n---\n\n# Trip plan\n\nPack light.",
        ),
      });
    await expect(dialog(page)).toContainText("Imported 1 document.");
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await expect(row(page, "Trip plan")).toBeVisible();
    await expect(editor(page)).toContainText("Pack light.", {
      timeout: 30_000,
    });
  });

  test("an Export all zip restores into a fresh browser", async ({
    browser,
  }) => {
    const source = await browser.newContext();
    const from = await source.newPage();
    await openLibrary(from);
    await newDocument(from, "Q4 plan", "Ship the library.");
    const zip = await exportAll(from);
    await source.close();

    const target = await browser.newContext();
    const to = await target.newPage();
    await openLibrary(to);
    await importFiles(to, [
      {
        name: "backup.zip",
        mimeType: "application/zip",
        buffer: Buffer.from(zip),
      },
    ]);
    await expect(dialog(to)).toContainText("Imported 1 document.");
    await dialog(to).getByRole("button", { name: "Done" }).click();
    await expect(row(to, "Q4 plan")).toBeVisible();
    await row(to, "Q4 plan").click();
    await expect(editor(to)).toContainText("Ship the library.", {
      timeout: 30_000,
    });
    await target.close();
  });

  test("a backup of a document already here: keep a copy, or restore and undo", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Q4 plan", "First draft.");
    const zip = await exportAll(page);
    let tinydoc: Uint8Array | null = null;
    for await (const entry of readZipEntries(zip))
      if (entry.path.endsWith(".tinydoc")) tinydoc = entry.data;
    const backup = {
      name: "Q4 plan.tinydoc",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(tinydoc as Uint8Array),
    };

    // The document moves on after the backup.
    await row(page, "Q4 plan").click();
    await editor(page).locator("p").last().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Later edit.");
    await expect(editor(page)).toContainText("Later edit.");

    // Keep as separate copy.
    await importFiles(page, [backup]);
    await expect(dialog(page)).toContainText("Imported 0 documents.");
    await dialog(page).getByRole("button", { name: "Next" }).click();
    await expect(dialog(page)).toContainText(
      'This is a backup of "Q4 plan" from',
    );
    await dialog(page)
      .getByRole("button", { name: "Keep as separate copy" })
      .click();
    await expect(
      page
        .getByRole("tree", { name: "Library" })
        .getByRole("treeitem", { name: "Q4 plan" }),
    ).toHaveCount(2);

    // Restore this version into the original, then undo it.
    await importFiles(page, [backup]);
    await dialog(page).getByRole("button", { name: "Next" }).click();
    await dialog(page)
      .getByRole("button", { name: "Restore this version…" })
      .click();
    await expect(dialog(page)).toContainText("You can undo it.");
    await dialog(page)
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await expect(editor(page)).not.toContainText("Later edit.", {
      timeout: 30_000,
    });
    await expect(editor(page)).toContainText("First draft.");
    await editor(page).click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+z" : "Control+z",
    );
    await expect(editor(page)).toContainText("Later edit.");
  });

  test("a hostile zip is refused whole, with details", async ({ page }) => {
    await openLibrary(page);
    const chunks: Uint8Array[] = [];
    const zip = new Zip((_error, chunk) => chunks.push(chunk));
    const evil = new ZipPassThrough("../../evil.md");
    zip.add(evil);
    evil.push(strToU8("# Evil\n"), true);
    zip.end();
    await page.getByRole("button", { name: "Import…" }).click();
    await dialog(page)
      .getByTestId("import-files")
      .setInputFiles({
        name: "evil.zip",
        mimeType: "application/zip",
        buffer: Buffer.concat(chunks),
      });
    await expect(dialog(page)).toContainText(
      "Imported 0 documents. 1 file couldn't be read.",
    );
    await dialog(page).getByRole("button", { name: "Show details" }).click();
    await expect(dialog(page).getByTestId("import-details")).toContainText(
      "evil.zip: has an unsafe name",
    );
  });

  test("files dropped on My documents are imported", async ({ page }) => {
    await openLibrary(page);
    const data = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(["# Dropped notes\n\nFrom the desktop."], "dropped.md", {
          type: "text/markdown",
        }),
      );
      return transfer;
    });
    // The library is up (its listeners too) once the first run shows.
    await expect(page.getByRole("button", { name: "Import…" })).toBeVisible();
    await page
      .locator(".lw-shell")
      .dispatchEvent("dragover", { dataTransfer: data });
    await page
      .locator(".lw-shell")
      .dispatchEvent("drop", { dataTransfer: data });
    // The dialog's chunk may still be compiling in `next dev`.
    await expect(dialog(page)).toContainText("Imported 1 document.", {
      timeout: 30_000,
    });
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await expect(row(page, "Dropped notes")).toBeVisible();
  });

  test("a link or text dropped on My documents is ignored", async ({
    page,
  }) => {
    await openLibrary(page);
    await expect(page.getByRole("button", { name: "Import…" })).toBeVisible();
    const data = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.setData("text/uri-list", "https://example.com/");
      transfer.setData("text/plain", "https://example.com/");
      return transfer;
    });
    await page
      .locator(".lw-shell")
      .dispatchEvent("drop", { dataTransfer: data });
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("Restore this version from a read-only mirror tab changes nothing and says why", async ({
    context,
  }) => {
    const writer = await context.newPage();
    await openLibrary(writer);
    await newDocument(writer, "Q4 plan", "First draft.");
    const zip = await exportAll(writer);
    let tinydoc: Uint8Array | null = null;
    for await (const entry of readZipEntries(zip))
      if (entry.path.endsWith(".tinydoc")) tinydoc = entry.data;
    await editor(writer).locator("p").last().click();
    await writer.keyboard.press("End");
    await writer.keyboard.type(" Later edit.");
    await expect(editor(writer)).toContainText("Later edit.");

    // A second tab on the same document is a read-only mirror.
    const mirror = await context.newPage();
    await openLibrary(mirror);
    await importFiles(mirror, [
      {
        name: "Q4 plan.tinydoc",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(tinydoc as Uint8Array),
      },
    ]);
    await dialog(mirror).getByRole("button", { name: "Next" }).click();
    await dialog(mirror)
      .getByRole("button", { name: "Restore this version…" })
      .click();
    await dialog(mirror)
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await expect(
      mirror.getByText("This document is being edited in another tab.", {
        exact: false,
      }),
    ).toBeAttached({ timeout: 30_000 });
    // The writer's text is untouched.
    await expect(editor(writer)).toContainText("Later edit.");
  });
});
