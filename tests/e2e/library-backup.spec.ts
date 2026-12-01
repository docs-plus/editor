/**
 * Backups in My documents (web library §6.1, §6.2, W7): Export all from
 * the storage card downloads a backup zip that holds `library.json` and
 * each document; the reminder pill and card; the first-run nudge. Needs a
 * dev server with `NEXT_PUBLIC_LIBRARY=1`; each test starts empty.
 */
import { readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { readZipEntries } from "../../lib/archive/zip";

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");

async function openLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
}

async function newDocument(page: Page, title: string): Promise<void> {
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await expect(
    page
      .getByRole("tree", { name: "Library" })
      .getByRole("treeitem", { name: title, exact: true }),
  ).toBeVisible();
}

test.describe("library backups", () => {
  test("Export all downloads a backup zip with library.json and each document", async ({
    page,
  }) => {
    // The download path (Chromium would otherwise open its save picker).
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "showSaveFilePicker");
    });
    await openLibrary(page);
    await newDocument(page, "Q4 plan");
    await page.getByTestId("browser-chip").click();
    const download = page.waitForEvent("download");
    await page
      .locator(".lw-storage-card")
      .getByRole("button", { name: "Export all…" })
      .first()
      .click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^TinyDocy backup \d{4}-\d{2}-\d{2}\.zip$/,
    );
    await expect(page.locator('[data-export="done"]')).toContainText(
      "Exported 1 document.",
    );
    const bytes = new Uint8Array(await readFile((await file.path()) as string));
    const paths: string[] = [];
    let json = "";
    for await (const entry of readZipEntries(bytes)) {
      paths.push(entry.path);
      if (entry.path === "library.json")
        json = new TextDecoder().decode(entry.data);
    }
    expect(paths[0]).toBe("library.json");
    expect(JSON.parse(json).docs).toHaveLength(1);
    expect(paths).toContainEqual(
      expect.stringMatching(/^Documents\/Q4 plan-[0-9a-f]{8}\.tinydoc$/),
    );
    expect(paths).toContainEqual(
      expect.stringMatching(/^Documents\/Q4 plan-[0-9a-f]{8}\.md$/),
    );
  });

  test("the reminder pill opens the card, and Remind me in a week hides it", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Notes");
    // The library began a month ago: a backup is due.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("tinydocy-library");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("meta", "readwrite");
            tx.objectStore("meta").put({
              key: "created_at",
              value: Date.now() - 30 * 24 * 60 * 60 * 1000,
            });
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        }),
    );
    await page.reload();
    const pill = sidebar(page).getByRole("button", {
      name: "Back up your documents",
    });
    await expect(pill).toBeVisible({ timeout: 30_000 });
    await pill.click();
    const card = page.locator(".lw-reminder-card");
    await expect(card).toContainText(
      "You changed 1 document since you started.",
    );
    await card.getByRole("button", { name: "Remind me in a week" }).click();
    await expect(pill).toHaveCount(0);
  });

  test("the storage card opens once by itself at 3 documents, not while writing", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "One");
    await newDocument(page, "Two");
    await expect(page.locator(".lw-storage-card")).toHaveCount(0);
    await newDocument(page, "Three");
    // Never while writing: it waits for a list.
    await expect(page.locator(".lw-storage-card")).toHaveCount(0);
    await sidebar(page).getByRole("button", { name: "Recent" }).click();
    await expect(page.locator(".lw-storage-card")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
    await sidebar(page).getByRole("button", { name: "Recent" }).click();
    await expect(page.locator(".lw-storage-card")).toHaveCount(0);
  });

  test("Export all from the delete dialog closes it and shows the export", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "showSaveFilePicker");
    });
    await openLibrary(page);
    await newDocument(page, "Keep this");
    await page.getByTestId("browser-chip").click();
    await page
      .locator(".lw-storage-card")
      .getByRole("button", { name: "Delete my library from this browser…" })
      .click();
    const download = page.waitForEvent("download");
    await page
      .getByTestId("delete-library")
      .getByRole("button", { name: "Export all…" })
      .click();
    await expect(page.getByTestId("delete-library")).toHaveCount(0);
    await download;
    await expect(page.locator('[data-export="done"]')).toContainText(
      "Exported 1 document.",
    );
    // Nothing was deleted.
    await expect(
      page
        .getByRole("tree", { name: "Library" })
        .getByRole("treeitem", { name: "Keep this" }),
    ).toBeVisible();
  });
});
