/**
 * Version history in the packaged app (P4.8; details spec §7):
 * - Save Version… names the document as it is; Version History… lists it
 *   with a read-only preview of that version only.
 * - Restore This Version saves the current text as an automatic version,
 *   then brings the chosen one back as one forward edit: the pill's Undo
 *   puts today's text back in one step.
 * - Versions are stored by the worker (`versions.list` after a relaunch).
 * - The Updated marker: a document with a stored `remote` update (seeded
 *   headlessly, as Live will store them) shows "Updated" in the sidebar
 *   until it is opened.
 * `DESIGN_SHOTS=<dir>` adds the dialog and marker shots, light and dark,
 * at 1280 and 390 px.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { openUserLibrary, seedStale } from "@/tests/helpers/stale-library";

import { firstPage, type Launched, launch, newUserData, ROOT } from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

const tree = (page: Page) => page.getByRole("tree", { name: "Library" });

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(RESULTS, { recursive: true });
  const path = join(RESULTS, `${name}.png`);
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

async function variants(launched: Launched, page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1280, 390]) {
      await launched.app.evaluate(
        ({ BrowserWindow }, size) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.setMinimumSize(320, 400);
          window.setContentSize(size.width, size.height);
        },
        { width, height: width === 390 ? 844 : 820 },
      );
      await page.waitForTimeout(300);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await launched.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820),
  );
  await page.waitForTimeout(300);
}

async function docIdOf(page: Page, title: string): Promise<string> {
  const id = await page.evaluate(async (wanted) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    const docs = (answer.value as { docs: { id: string; title: string }[] })
      .docs;
    return docs.find((doc) => doc.title === wanted)?.id ?? null;
  }, title);
  if (!id) throw new Error(`no document titled ${title}`);
  return id;
}

async function openHistory(page: Page, docId: string) {
  await tree(page)
    .locator(`[role="treeitem"][data-key="doc:${docId}"] .lib-row`)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Version History…" }).click();
  const dialog = page.getByTestId("versions-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("save a named version, preview it, restore it as one undoable step", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.type("History");
  await page.keyboard.press("Enter");
  await page.keyboard.type("The first draft.");
  await expect(
    tree(page).getByRole("treeitem", { name: /History/ }),
  ).toBeVisible({ timeout: 15_000 });
  const docId = await expect
    .poll(() => docIdOf(page, "History").catch(() => ""), { timeout: 15_000 })
    .not.toBe("")
    .then(() => docIdOf(page, "History"));

  // No versions yet; Save Version… names this one.
  let dialog = await openHistory(page, docId);
  await expect(dialog).toContainText("Version history of “History”");
  await expect(dialog).toContainText("No versions yet.");
  await dialog.getByRole("button", { name: "Save Version…" }).click();
  await dialog
    .getByRole("textbox", { name: "Version name" })
    .fill("First draft");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("option", { name: /First draft/ }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByTestId("version-preview")).toContainText(
    "The first draft.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  // Later edits; the preview still shows the version only.
  await page.locator(`${EDITOR} p`).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Later edits.");
  dialog = await openHistory(page, docId);
  const preview = dialog.getByTestId("version-preview");
  await expect(preview).toContainText("The first draft.");
  await expect(preview).not.toContainText("Later edits.");
  await expect(preview.locator("[contenteditable]")).toHaveCount(0);
  // Keyboard: the list is a listbox whose selected option is tabbable.
  await expect(dialog.getByRole("listbox", { name: "Versions" })).toBeVisible();
  await variants(launched, page, "versions-dialog");

  // Restore: the current text becomes an automatic version first.
  await dialog.getByRole("button", { name: "Restore This Version" }).click();
  await expect(dialog).toBeHidden();
  await expect(editor).not.toContainText("Later edits.");
  await expect(editor).toContainText("The first draft.");
  const pill = page.locator("[data-status-pill]");
  // The names are in first-strong isolates (FSI … PDI).
  await expect(pill).toContainText(
    "Restored “\u2068History\u2069” to “\u2068First draft\u2069”.",
  );
  // Undo brings the later edits back in one step.
  await pill.getByRole("button", { name: "Undo" }).click();
  await expect(editor).toContainText("Later edits.");
  await expect(editor).toContainText("The first draft.");

  // The text before the restore was kept as an automatic version.
  dialog = await openHistory(page, docId);
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByRole("option").first()).toContainText(
    "Automatic version",
  );
  await expect(dialog.getByTestId("version-preview")).toContainText(
    "Later edits.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Stored by the worker: still there after a relaunch.
  const { userData } = launched;
  await launched.app.close();
  current = await launch({ userData });
  const again = await firstPage(current.app);
  await again.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const listed = await again.evaluate(async (id) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("versions.list", { docId: id });
    return (answer.value as { kind: string; label: string | null }[]).map(
      (v) => [v.kind, v.label],
    );
  }, docId);
  expect(listed).toEqual([
    ["auto", null],
    ["labelled", "First draft"],
  ]);
});

test("a document someone else changed shows Updated until it is opened", async () => {
  const userData = newUserData();
  // The library exists after a first start.
  current = await launch({ userData });
  await (await firstPage(current.app))
    .locator(EDITOR)
    .first()
    .waitFor({ timeout: 60_000 });
  await current.app.close();
  current = null;

  const library = openUserLibrary(userData);
  const id = randomUUID();
  seedStale(library, [
    {
      id,
      key: randomUUID().replaceAll("-", ""),
      json: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Shared notes" }],
          },
        ],
      },
    },
  ]);
  // A change from someone else, stored as Live will store it.
  library.claim(id, "seed");
  const remote = new Y.Doc();
  remote.getMap("meta").set("touched", true);
  library.append(id, "seed", {
    origin: "remote",
    update: Y.encodeStateAsUpdate(remote),
  });
  library.close(id, "seed");
  library.shutdown();

  current = await launch({ userData });
  const page = await firstPage(current.app);
  const row = tree(page).getByRole("treeitem", { name: /Shared notes/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.locator("[data-updated]")).toHaveCount(1);
  await expect(row).toHaveAccessibleName(/^Shared notes\s*, Updated$/);
  await variants(current, page, "versions-updated-marker");

  await row.click();
  await expect(page.locator(`${EDITOR} h1`).first()).toHaveText("Shared notes");
  await expect(row.locator("[data-updated]")).toHaveCount(0);
});

test("File › Version History… and ⋯ › Version History… open the shown document's history", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.type("Menus");
  await expect(tree(page).getByRole("treeitem", { name: /Menus/ })).toBeVisible(
    { timeout: 15_000 },
  );

  // The native menu, clicked as the OS would.
  const enabled = await launched.app.evaluate(
    ({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("doc.versions")?.enabled,
  );
  expect(enabled).toBe(true);
  await launched.app.evaluate(({ BrowserWindow, Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("doc.versions");
    const window = BrowserWindow.getAllWindows()[0];
    item?.click(undefined, window, window.webContents);
  });
  const dialog = page.getByTestId("versions-dialog");
  await expect(dialog).toContainText("Version history of “Menus”");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  // The document's ⋯ menu.
  await page.getByRole("button", { name: "More formatting" }).click();
  await page.getByRole("menuitem", { name: "Version History…" }).click();
  await expect(dialog).toContainText("Version history of “Menus”");
});
