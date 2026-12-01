/**
 * The backup folder in My documents (web library §6.3, W8), Chromium
 * only. The folder picker is replaced by a folder in the origin private
 * file system (OPFS), whose handles behave like a picked folder's: they
 * write through `createWritable()`, answer `queryPermission`, and survive
 * in IndexedDB. Needs a dev server with `NEXT_PUBLIC_LIBRARY=1`; each test
 * starts empty.
 */
import { expect, type Page, test } from "@playwright/test";

import { convertDocumentAsync } from "../../lib/import/convert-document";
import { encodeDraftJson } from "../../lib/import/encode-draft";
import { convertImportFile } from "../../lib/import/single-file";
import { IdbBlobStore } from "../../lib/platform/web/library/idb-blob-store";
import { importIntoLibrary } from "../../lib/platform/web/library/import-library";
import { readWebLibraryStores } from "../../lib/platform/web/library/library-json";
import { createFakeBrowser } from "../helpers/fake-idb";

/** `FOLDER_SHOTS_DIR=<dir>` also saves the design-review screenshots. */
const SHOTS = process.env.FOLDER_SHOTS_DIR;

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const card = (page: Page) => page.locator(".lw-storage-card").last();

/** `showDirectoryPicker` answers with the OPFS folder `name`. */
async function pickerReturns(page: Page, name: string) {
  await page.addInitScript((folder) => {
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle(folder, {
          create: true,
        }),
    });
  }, name);
}

/** Every file under the OPFS folder `name`, as paths. */
function listFolder(page: Page, name: string): Promise<string[]> {
  return page.evaluate(async (folder) => {
    type Dir = FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    };
    const out: string[] = [];
    const walk = async (dir: Dir, prefix: string) => {
      for await (const [entry, handle] of dir.entries()) {
        if (handle.kind === "directory")
          await walk(handle as Dir, `${prefix}${entry}/`);
        else out.push(`${prefix}${entry}`);
      }
    };
    const root = await navigator.storage.getDirectory();
    await walk(
      (await root.getDirectoryHandle(folder, { create: true })) as Dir,
      "",
    );
    return out.sort();
  }, name);
}

/** The header's This browser chip shows at every width (the sidebar not). */
const row = (page: Page, title: string) =>
  page
    .getByRole("tree", { name: "Library" })
    .getByRole("treeitem", { name: title, exact: true });

/** Every file under the OPFS folder `name`, with its bytes. */
function readFolder(
  page: Page,
  name: string,
): Promise<{ path: string; data: number[] }[]> {
  return page.evaluate(async (folder) => {
    type Dir = FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    };
    const out: { path: string; data: number[] }[] = [];
    const walk = async (dir: Dir, prefix: string) => {
      for await (const [entry, handle] of dir.entries()) {
        if (handle.kind === "directory")
          await walk(handle as Dir, `${prefix}${entry}/`);
        else {
          // A mirror may remove an old file while this walks the folder.
          try {
            const file = await (handle as FileSystemFileHandle).getFile();
            out.push({
              path: `${prefix}${entry}`,
              data: [...new Uint8Array(await file.arrayBuffer())],
            });
          } catch {
            // Gone meanwhile: the next poll reads the folder again.
          }
        }
      }
    };
    const root = await navigator.storage.getDirectory();
    await walk((await root.getDirectoryHandle(folder)) as Dir, "");
    return out;
  }, name);
}

/** The document ids this browser's library holds (Trash included). */
function libraryDocIds(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open("tinydocy-library");
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction("docs").objectStore("docs").getAllKeys();
          all.onsuccess = () => {
            db.close();
            resolve((all.result as string[]).sort());
          };
        };
      }),
  );
}

async function openLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  await expect(page.getByTestId("browser-chip")).toBeVisible({
    timeout: 30_000,
  });
}

async function newDocument(page: Page, title: string): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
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

test.describe("library backup folder", () => {
  test("Back up to a folder… mirrors the library, and stays connected after a reload", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Chromium has the folder picker");
    await pickerReturns(page, "Backups");
    await openLibrary(page);
    await newDocument(page, "Q4 plan");
    await page.getByTestId("browser-chip").click();
    await card(page)
      .getByRole("button", { name: "Back up to a folder…" })
      .click();
    await expect(card(page)).toContainText(
      "Backing up to the folder “Backups”.",
    );
    await expect(card(page)).toContainText(/Last backup at/);
    await expect
      .poll(() => listFolder(page, "Backups"))
      .toEqual(
        expect.arrayContaining([
          ".tinydocy-backup.json",
          "library.json",
          expect.stringMatching(/^Documents\/Q4 plan-[0-9a-f]{8}\.tinydoc$/),
          expect.stringMatching(/^Documents\/Q4 plan-[0-9a-f]{8}\.md$/),
        ]),
      );

    // The handle survives in IndexedDB: still connected, no button.
    await page.reload();
    await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("browser-chip").click();
    await expect(card(page)).toContainText(
      "Backing up to the folder “Backups”.",
    );
    await expect(
      card(page).getByRole("button", { name: "Back up to a folder…" }),
    ).toHaveCount(0);
    await expect(
      card(page).getByRole("button", { name: "Choose another folder…" }),
    ).toBeVisible();
  });

  test("after a move, Trash, restore and folder rename, the folder imports back whole", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Chromium has the folder picker");
    test.setTimeout(120_000);
    await pickerReturns(page, "Backups");
    await openLibrary(page);
    for (const title of ["Alpha", "Beta", "Gamma"])
      await newDocument(page, title);
    await sidebar(page)
      .getByRole("button", { name: "New Folder", exact: true })
      .click();
    const folderName = page.getByRole("textbox", { name: "Folder name" });
    await folderName.fill("Work");
    await folderName.press("Enter");
    await expect(row(page, "Work")).toBeVisible();

    await page.getByTestId("browser-chip").click();
    await card(page)
      .getByRole("button", { name: "Back up to a folder…" })
      .click();
    await expect(card(page)).toContainText(/Last backup at/);
    await page.keyboard.press("Escape");

    // Move Alpha into Work (Move to…), Trash Beta, Trash and restore
    // Gamma (⌘Z), rename Work: none of these changes a document.
    await row(page, "Alpha").focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: /^Move to…/ }).click();
    const move = page.getByRole("dialog", { name: "Move “Alpha”" });
    await move.getByRole("treeitem", { name: "Work" }).click();
    await page.keyboard.press("Enter");
    await expect(move).toBeHidden();
    await row(page, "Beta").focus();
    await page.keyboard.press("Delete");
    await expect(row(page, "Beta")).toHaveCount(0);
    await row(page, "Gamma").focus();
    await page.keyboard.press("Delete");
    await expect(row(page, "Gamma")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    // ⌘Z returns focus to the restored row once the restore is stored (as
    // library-sidebar.spec asserts); renaming Work waits for that, or F2
    // would land on Gamma.
    await expect(row(page, "Gamma")).toBeFocused();
    await row(page, "Work").focus();
    await page.keyboard.press("F2");
    const rename = page.getByRole("textbox", { name: "Folder name" });
    await rename.fill("Projects");
    await rename.press("Enter");
    await expect(row(page, "Projects")).toBeVisible();
    // Nothing was made by a stray press: no "New Folder", no other rename.
    await expect(
      page.getByRole("tree", { name: "Library" }).getByRole("treeitem", {
        name: /^New Folder/,
      }),
    ).toHaveCount(0);
    for (const title of ["Alpha", "Gamma"])
      await expect(row(page, title)).toHaveCount(1);

    // Opening the library mirrors again.
    await page.reload();
    await expect(page.getByTestId("browser-chip")).toBeVisible({
      timeout: 30_000,
    });
    const ids = await libraryDocIds(page);
    expect(ids).toHaveLength(3);
    let files: { path: string; data: number[] }[] = [];
    await expect
      .poll(
        async () => {
          files = await readFolder(page, "Backups");
          const json = files.find((file) => file.path === "library.json");
          if (!json) return "no library.json";
          const listed = JSON.parse(
            new TextDecoder().decode(new Uint8Array(json.data)),
          ) as { docs: { file: string }[] };
          const paths = new Set(files.map((file) => file.path));
          // The mirror is done: every listed file there, old ones gone.
          return listed.docs.every((doc) => paths.has(doc.file)) &&
            listed.docs.some((doc) =>
              doc.file.startsWith("Documents/Projects/"),
            ) &&
            files.filter((file) => file.path.endsWith(".tinydoc")).length === 3
            ? "ok"
            : listed.docs.map((doc) => doc.file).join(", ");
        },
        { timeout: 30_000 },
      )
      .toBe("ok");
    // Each document's files are in the folder once: old ones were removed.
    expect(files.filter((file) => file.path.endsWith(".tinydoc"))).toHaveLength(
      3,
    );

    // Import the folder into an empty library: every document comes back.
    const browser = createFakeBrowser();
    const fresh = await browser.open();
    try {
      const report = await importIntoLibrary({
        library: fresh,
        blobs: new IdbBlobStore({ library: fresh, keyRange: browser.keyRange }),
        files: files
          .filter((file) => !file.path.startsWith("."))
          .map((file) => ({
            path: `Backups/${file.path}`,
            blob: new Blob([new Uint8Array(file.data)]),
          })),
        converter: {
          convert: async (name, bytes) => convertImportFile(name, bytes),
          convertDocument: (name, bytes) => convertDocumentAsync(name, bytes),
          encodeDocument: async (json, title) => encodeDraftJson(json, title),
        },
        // A backup with `library.json` never reaches the import engine's
        // sanitiser or image step (IM4): stand-ins.
        htmlToBlocks: () => [],
        prepareImage: async () => "data:image/png;base64,iVBORw0KGgo=",
      });
      expect(report.failed).toEqual([]);
      const back = await readWebLibraryStores(fresh);
      expect(back.docs.map((doc) => doc.id).sort()).toEqual(ids);
      expect(back.docs.filter((doc) => doc.trashed_at !== null)).toHaveLength(
        1,
      );
    } finally {
      fresh.close();
    }
  });

  test("a folder holding another library's backups is refused", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Chromium has the folder picker");
    await pickerReturns(page, "Other");
    await openLibrary(page);
    await page.evaluate(async () => {
      const dir = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("Other", { create: true });
      const file = await dir.getFileHandle(".tinydocy-backup.json", {
        create: true,
      });
      const writable = await file.createWritable();
      await writable.write('{"library_id":"another-library"}');
      await writable.close();
    });
    await page.getByTestId("browser-chip").click();
    await card(page)
      .getByRole("button", { name: "Back up to a folder…" })
      .click();
    await expect(card(page).getByRole("alert")).toHaveText(
      "This folder holds backups from another library. Choose an empty folder, or a folder used only by this browser.",
    );
    expect(await listFolder(page, "Other")).toEqual([".tinydocy-backup.json"]);
  });

  for (const [label, viewport, dark] of [
    ["desktop-light", { width: 1280, height: 800 }, false],
    ["desktop-dark", { width: 1280, height: 800 }, true],
    ["390-light", { width: 390, height: 844 }, false],
    ["390-dark", { width: 390, height: 844 }, true],
  ] as const) {
    test(`after a permission reset, Reconnect resumes backups (${label})`, async ({
      page,
      browserName,
    }) => {
      test.skip(browserName !== "chromium", "Chromium has the folder picker");
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
      await page.addInitScript((dark) => {
        localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
      }, dark);
      await pickerReturns(page, "Backups");
      await openLibrary(page);
      await page.getByTestId("browser-chip").click();
      await card(page)
        .getByRole("button", { name: "Back up to a folder…" })
        .click();
      await expect(card(page)).toContainText(/Last backup at/);
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/connected-${label}.png` });

      // The browser forgot the grant (as after a restart without "Allow on
      // every visit"): the next visit asks for a click.
      await page.addInitScript(() => {
        const state = { permission: "prompt" };
        const proto = FileSystemHandle.prototype as unknown as {
          queryPermission: () => Promise<string>;
          requestPermission: () => Promise<string>;
        };
        proto.queryPermission = async () => state.permission;
        proto.requestPermission = async () => {
          state.permission = "granted";
          return "granted";
        };
      });
      await page.reload();
      // Its name: the chip's text, or on a phone (M21) the header button's
      // label, whose warning is a dot.
      await expect(page.getByTestId("browser-chip")).toHaveAccessibleName(
        /Reconnect backups/,
      );
      await page.getByTestId("browser-chip").click();
      await expect(card(page)).toContainText(
        "Reconnect your backup folder to keep backing up.",
      );
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/reconnect-${label}.png` });
      await card(page).getByRole("button", { name: "Reconnect" }).click();
      await expect(card(page)).toContainText(
        "Backing up to the folder “Backups”.",
      );
    });
  }

  test("without a folder picker nothing is offered", async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "showDirectoryPicker");
    });
    await openLibrary(page);
    await page.getByTestId("browser-chip").click();
    await expect(card(page)).toBeVisible();
    await expect(
      card(page).getByRole("button", { name: "Back up to a folder…" }),
    ).toHaveCount(0);
  });
});
