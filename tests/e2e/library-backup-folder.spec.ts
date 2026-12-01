/**
 * The backup folder in My documents (web library §6.3, W8), Chromium
 * only. The folder picker is replaced by a folder in the origin private
 * file system (OPFS), whose handles behave like a picked folder's: they
 * write through `createWritable()`, answer `queryPermission`, and survive
 * in IndexedDB. Needs a dev server with `NEXT_PUBLIC_LIBRARY=1`; each test
 * starts empty.
 */
import { expect, type Page, test } from "@playwright/test";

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
async function openLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  await expect(page.getByTestId("browser-chip")).toBeVisible({
    timeout: 30_000,
  });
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
      await expect(page.getByTestId("browser-chip")).toContainText(
        "Reconnect backups",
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
