/**
 * The readable backup folder in the packaged app (P2.9b follow-up; plan
 * §3.2, UX §5.1 and §7 Storage): Back up now writes a `.md` and a
 * `.tinydoc` of each document into the folder, Change… takes a folder
 * only from main's own picker (stubbed here, in main) and refuses the
 * library's, and a folder that goes missing shows the failing copy with
 * Try Again and Change Folder…. A test userData keeps the default folder
 * inside it (`<userData>/TinyDocy Backups`), never in the home folder.
 *
 * Screenshots for the design review land in `test-results-electron/`
 * (`backups-*.png`); `DESIGN_SHOTS=<dir>` also copies them there.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { diagnostics, firstPage, type Launched, launch, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function shot(page: Page, name: string): Promise<void> {
  const path = join(RESULTS, `${name}.png`);
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

/** The next folder picker answers with `path` (main's `dialog`, stubbed). */
function stubFolder(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [picked],
    })) as typeof dialog.showOpenDialog;
  }, path);
}

async function documentWindow(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

async function openStorage(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await launched.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page.getByTestId("backup-status")).not.toHaveText("…");
  return page;
}

/** Types a title and a line, and waits until storage has them. */
async function write(page: Page, title: string, line: string) {
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type(line);
  // Stored, with the title the library lists (the mirror names files by it).
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
          await t.invoke("doc.flush", {});
          const answer = await t.invoke("index.sidebar", {});
          return answer.ok
            ? (answer.value as { docs: { title: string }[] }).docs.map(
                (doc) => doc.title,
              )
            : [];
        }),
      { timeout: 20_000 },
    )
    .toContain(title);
}

/** The Settings window at 390 px, with no sideways scroll. */
async function phoneWidth(launched: Launched, settings: Page) {
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (window.webContents.getURL().includes("/settings")) {
        window.setMinimumSize(300, 400);
        window.setSize(390, 844);
      }
  });
  await expect
    .poll(() => settings.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(390);
  expect(
    await settings.evaluate(
      () =>
        document.scrollingElement !== null &&
        document.scrollingElement.scrollWidth <= window.innerWidth &&
        [...document.querySelectorAll<HTMLElement>(".st-pane")].every(
          (pane) => pane.scrollWidth <= pane.clientWidth,
        ),
    ),
  ).toBe(true);
}

const backupFiles = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder).filter((name) => !name.startsWith("."))
    : [];

test("Back up now writes a readable copy of each document", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Q4 plan", "Ship the desktop app.");
  const settings = await openStorage(launched);
  const folder = join(launched.userData, "TinyDocy Backups");
  await expect(settings.getByTestId("backup-folder")).toHaveText(
    /TinyDocy Backups$/,
  );
  await settings.getByRole("button", { name: "Back up now" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
    { timeout: 30_000 },
  );
  const files = backupFiles(folder);
  const md = files.find((name) => /^Q4 plan-[0-9a-f]{8}\.md$/.test(name));
  expect(md).toBeTruthy();
  expect(files).toContain(md?.replace(/\.md$/, ".tinydoc"));
  const text = readFileSync(join(folder, md as string), "utf8");
  expect(text).toContain('title: "Q4 plan"');
  expect(text).toContain("Ship the desktop app.");
  expect(
    readFileSync(join(folder, (md as string).replace(/\.md$/, ".tinydoc")))
      .subarray(0, 8)
      .toString(),
  ).toBe("TINYDOC2");
  await shot(settings, "backups-storage-light");

  // Dark, then a phone-width window (the pane reflows; no sideways scroll).
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Dark" }).click();
  await settings.getByRole("tab", { name: "Storage" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup/,
  );
  await shot(settings, "backups-storage-dark");
  await phoneWidth(launched, settings);
  await shot(settings, "backups-storage-dark-390");
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Light" }).click();
  await settings.getByRole("tab", { name: "Storage" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup/,
  );
  await phoneWidth(launched, settings);
  await shot(settings, "backups-storage-light-390");
});

test("Change… takes main's picker only, refuses the library, and shows a failing folder", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Moved", "To a new folder.");
  const settings = await openStorage(launched);

  // The library's own folder is refused.
  await stubFolder(launched.app, join(launched.userData, "library"));
  await settings.getByRole("button", { name: "Change…" }).click();
  await expect(settings.locator(".st-error")).toHaveText(
    "Choose a folder outside TinyDocy's library.",
  );

  const chosen = mkdtempSync(join(tmpdir(), "tinydocy-backups-"));
  await stubFolder(launched.app, chosen);
  await settings.getByRole("button", { name: "Change…" }).click();
  await expect(settings.getByTestId("backup-folder")).toHaveText(
    /tinydocy-backups-/,
  );
  await expect
    .poll(() => backupFiles(chosen).filter((n) => n.startsWith("Moved-")), {
      timeout: 30_000,
    })
    .toHaveLength(2);
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
  );

  // The folder goes away (an unplugged drive): the pane says so.
  rmSync(chosen, { recursive: true, force: true });
  await settings.getByRole("button", { name: "Back up now" }).click();
  const status = settings.getByTestId("backup-status");
  await expect(status).toHaveAttribute("data-problem", "missing", {
    timeout: 30_000,
  });
  await expect(status).toContainText("Backups aren't being written to");
  await expect(status).toContainText("Your documents are safe in the library.");
  await expect(status).toContainText(
    "Reason: The folder can't be found, or it isn't the one TinyDocy was backing up to.",
  );
  // A chosen folder is never re-created.
  expect(existsSync(chosen)).toBe(false);
  await expect(
    settings.getByRole("button", { name: "Change Folder…" }),
  ).toBeVisible();
  await expect(settings.getByRole("button", { name: "Try Again" })).toBeEnabled(
    {
      timeout: 30_000,
    },
  );
  await shot(settings, "backups-storage-failing-light");

  // The choice survives a restart (main's own prefs, `meta('prefs')`).
  await launched.app.close();
  current = await launch({ userData: launched.userData });
  await documentWindow(current);
  const again = await openStorage(current);
  await expect(again.getByTestId("backup-folder")).toHaveText(
    /tinydocy-backups-/,
  );
});

test("the page can't name a backup folder", async () => {
  current = await launch();
  const launched = current;
  await documentWindow(launched);
  const settings = await openStorage(launched);
  const answers = await settings.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const code = async (channel: string, args: unknown) => {
      const result = await t.invoke(channel, args);
      return result.ok ? "ok" : result.error?.code;
    };
    return {
      path: await code("backup.chooseFolder", { path: "/tmp" }),
      prefs: await code("prefs.set", { backupFolder: "/tmp" }),
    };
  });
  expect(answers).toEqual({
    path: "invalid_argument",
    prefs: "invalid_argument",
  });
  const doc = await firstPage(launched.app);
  const fromDocument = await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const result = await t.invoke("backup.chooseFolder", {});
    return result.ok ? "ok" : result.error?.code;
  });
  expect(fromDocument).toBe("forbidden");
});

/** The next file picker answers with `paths`, and keeps its options. */
function stubFiles(app: ElectronApplication, paths: string[]) {
  return app.evaluate(({ dialog }, picked) => {
    const g = globalThis as { __pickerOptions?: unknown[] };
    g.__pickerOptions = [];
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      g.__pickerOptions?.push(args.at(-1));
      return { canceled: false, filePaths: picked };
    }) as typeof dialog.showOpenDialog;
  }, paths);
}

const pickerOptions = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (globalThis as { __pickerOptions?: Array<Record<string, unknown>> })
        .__pickerOptions ?? [],
  );

async function storedTitles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    return answer.ok
      ? (answer.value as { docs: { title: string }[] }).docs.map((d) => d.title)
      : [];
  });
}

test("Restore from backup… brings documents back from another library's backup files", async () => {
  // A first library writes its backup folder.
  current = await launch();
  const first = current;
  await write(await documentWindow(first), "Q4 plan", "Ship the desktop app.");
  const firstSettings = await openStorage(first);
  await firstSettings.getByRole("button", { name: "Back up now" }).click();
  await expect(firstSettings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
    { timeout: 30_000 },
  );
  const folder = join(first.userData, "TinyDocy Backups");
  const backup = backupFiles(folder).find((name) => name.endsWith(".tinydoc"));
  expect(backup).toBeTruthy();
  await first.app.close();

  // A new library (a reinstall) restores from it.
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const settings = await openStorage(launched);
  const damaged = join(launched.userData, "damaged.tinydoc");
  writeFileSync(damaged, "not a backup");
  await stubFiles(launched.app, [join(folder, backup as string), damaged]);
  await settings.getByRole("button", { name: "Restore from backup…" }).click();
  const status = settings.getByTestId("restore-status");
  await expect(status).toHaveText(
    "1 of 2 documents were restored. 1 backup file couldn't be restored: damaged.tinydoc (damaged).",
    { timeout: 30_000 },
  );
  // The picker is main's, opening at this library's backup folder.
  const [options] = await pickerOptions(launched.app);
  expect(options.defaultPath).toBe(join(launched.userData, "TinyDocy Backups"));
  expect(options.properties).toContain("multiSelections");
  await expect.poll(() => storedTitles(doc)).toContain("Q4 plan");
  await shot(settings, "restore-storage-light");

  // Again: the document is here now, so it is left as it is.
  await stubFiles(launched.app, [join(folder, backup as string)]);
  await settings.getByRole("button", { name: "Restore from backup…" }).click();
  await expect(status).toHaveText(
    "This document is already in your library, so nothing was restored.",
  );
  expect(
    (await storedTitles(doc)).filter((title) => title === "Q4 plan"),
  ).toHaveLength(1);
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Dark" }).click();
  await settings.getByRole("tab", { name: "Storage" }).click();
  await settings.getByRole("button", { name: "Restore from backup…" }).click();
  await expect(status).toBeVisible();
  await shot(settings, "restore-storage-dark");
  await phoneWidth(launched, settings);
  await status.scrollIntoViewIfNeeded();
  await shot(settings, "restore-storage-dark-390");
});

test("the page can't hand Restore from backup a path", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const settings = await openStorage(launched);
  const fromSettings = await settings.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const result = await t.invoke("backup.restore", { paths: ["/etc/hosts"] });
    return result.ok ? "ok" : result.error?.code;
  });
  expect(fromSettings).toBe("invalid_argument");
  const fromDocument = await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const result = await t.invoke("backup.restore", {});
    return result.ok ? "ok" : result.error?.code;
  });
  expect(fromDocument).toBe("forbidden");
});

/** Empty documents, through the bridge (main → worker), retried when rate-limited. */
function createDocs(page: Page, count: number): Promise<void> {
  return page.evaluate(async (n) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    for (let i = 0; i < n; i += 1) {
      const id = crypto.randomUUID();
      for (;;) {
        const answer = await t.invoke("index.createDoc", {
          id,
          title: `Note ${i}`,
        });
        if (answer.ok) break;
        if (answer.error?.code !== "rate_limited")
          throw new Error(answer.error?.code);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }, count);
}

test("Export all… writes every document to a new folder, with progress and a summary", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Q4 plan", "Ship the desktop app.");
  const settings = await openStorage(launched);
  const parent = mkdtempSync(join(tmpdir(), "tinydocy-export-"));

  // The library's folder is refused before anything is written.
  await stubFolder(launched.app, join(launched.userData, "library"));
  await settings.getByRole("button", { name: "Export all…" }).click();
  await expect(settings.locator(".st-error")).toHaveText(
    "Choose a folder outside TinyDocy's library.",
  );

  await stubFolder(launched.app, parent);
  await settings.getByRole("button", { name: "Export all…" }).click();
  const status = settings.getByTestId("export-status");
  await expect(status).toHaveAttribute("data-outcome", "done", {
    timeout: 30_000,
  });
  const [folderName] = readdirSync(parent);
  expect(folderName).toMatch(/^TinyDocy Export \d{1,2} [A-Z][a-z]{2}$/);
  await expect(status).toHaveText(
    new RegExp(`^Exported \\d+ documents? to .*${folderName}\\.$`),
  );
  const files = readdirSync(join(parent, folderName));
  expect(files).toContain("Q4 plan.md");
  expect(files).toContain("Q4 plan.tinydoc");
  expect(
    readFileSync(join(parent, folderName, "Q4 plan.md"), "utf8"),
  ).toContain("Ship the desktop app.");
  await expect(
    settings.getByRole("button", { name: /^Show in/ }).last(),
  ).toBeVisible();
  await status.scrollIntoViewIfNeeded();
  await shot(settings, "export-storage-light");

  // A long export shows determinate progress and stops on Cancel.
  await createDocs(doc, 600);
  await stubFolder(launched.app, parent);
  await settings.getByRole("button", { name: "Export all…" }).click();
  const progress = settings.getByRole("progressbar", { name: "Export all" });
  await expect(progress).toBeVisible({ timeout: 10_000 });
  await expect(status).toHaveText(/^Exporting \d+ of 601…$/);
  await shot(settings, "export-storage-progress-light");
  await settings.getByRole("button", { name: "Cancel" }).click();
  await expect(status).toHaveAttribute("data-outcome", "cancelled", {
    timeout: 30_000,
  });
  await expect(status).toHaveText(
    /^Export stopped\. \d+ of 601 documents were exported to .*\(2\)\.$/,
  );
  await expect(progress).toBeHidden();
  const second = readdirSync(parent).find((name) => name.endsWith("(2)"));
  expect(second).toBeTruthy();
  expect(readdirSync(join(parent, second as string)).length).toBeLessThan(
    2 * 601,
  );
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Dark" }).click();
  await settings.getByRole("tab", { name: "Storage" }).click();
  await status.scrollIntoViewIfNeeded();
  await shot(settings, "export-storage-dark");
  await phoneWidth(launched, settings);
  await status.scrollIntoViewIfNeeded();
  await shot(settings, "export-storage-dark-390");
});

test("Export all takes no path from the page", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const settings = await openStorage(launched);
  const fromSettings = await settings.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const result = await t.invoke("backup.exportAll", { folder: "/tmp" });
    return result.ok ? "ok" : result.error?.code;
  });
  expect(fromSettings).toBe("invalid_argument");
  const fromDocument = await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const result = await t.invoke("backup.exportAll", {});
    return result.ok ? "ok" : result.error?.code;
  });
  expect(fromDocument).toBe("forbidden");
});

test("failing backups show a footer ⚠ with a popover, and the pill once a day", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Health", "Watch the footer.");
  const settings = await openStorage(launched);
  const chosen = mkdtempSync(join(tmpdir(), "tinydocy-health-"));
  await stubFolder(launched.app, chosen);
  await settings.getByRole("button", { name: "Change…" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
    { timeout: 30_000 },
  );
  const footer = doc.getByTestId("backups-health");
  await expect(footer).toBeHidden();

  // The folder goes away: every document window shows the ⚠, and one
  // shows the pill.
  rmSync(chosen, { recursive: true, force: true });
  await settings.getByRole("button", { name: "Back up now" }).click();
  await expect(footer).toBeVisible({ timeout: 30_000 });
  await expect(
    doc.getByText("Backups aren't being written. Your documents are safe."),
  ).toBeVisible();
  await settings.getByRole("tab", { name: "General" }).click();
  await expect(settings).toHaveTitle("General");
  await footer.click();
  const popover = doc.getByTestId("backups-health-popover");
  await expect(popover).toContainText(
    "Your documents are safe in the library.",
  );
  await expect(popover).toContainText("Reason: The folder can't be found");
  await shot(doc, "health-footer-light");
  // Dark, and a phone-width window (the sidebar is an overlay there).
  await doc.keyboard.press("Escape");
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Dark" }).click();
  await footer.click();
  await expect(popover).toBeVisible();
  await shot(doc, "health-footer-dark");
  await doc.keyboard.press("Escape");
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.getURL().includes("/settings")) {
        window.setMinimumSize(300, 400);
        window.setSize(390, 844);
      }
  });
  await expect
    .poll(() => doc.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(390);
  await doc.getByRole("button", { name: "Show sidebar" }).click();
  await expect(footer).toBeVisible();
  await shot(doc, "health-footer-dark-390");
  await doc.getByRole("button", { name: "Hide sidebar" }).click();
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.getURL().includes("/settings"))
        window.setSize(1280, 820);
  });
  await settings.getByRole("radio", { name: "Light" }).click();
  await footer.click();
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name: "Open Settings" }).click();
  // Settings comes forward on Storage (it was on General).
  await expect(settings).toHaveTitle("Storage");

  // Fine again, then failing again the same day: the ⚠ comes back, the
  // pill doesn't.
  mkdirSync(chosen);
  await stubFolder(launched.app, chosen);
  await settings.getByRole("button", { name: "Change Folder…" }).click();
  await expect(footer).toBeHidden({ timeout: 30_000 });
  rmSync(chosen, { recursive: true, force: true });
  await settings.getByRole("button", { name: "Back up now" }).click();
  await expect(footer).toBeVisible({ timeout: 30_000 });
  const pills = (await diagnostics(launched.app)).filter(
    (event) => event.event === "backups_pill",
  );
  expect(pills).toHaveLength(1);
});

/** The id of the stored document with this title. */
async function docIdOf(page: Page, title: string): Promise<string> {
  return page.evaluate(async (wanted) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    const docs = (answer.value as { docs: { id: string; title: string }[] })
      .docs;
    return docs.find((doc) => doc.title === wanted)?.id ?? "";
  }, title);
}

async function showInFinder(page: Page, id: string) {
  await page
    .getByRole("tree", { name: "Library" })
    .locator(`[role="treeitem"][data-key="doc:${id}"] .lib-row`)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Show in / }).click();
}

test("Show in Finder reveals a document's backup, making it first; failing backups get the sheet", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Reveal me", "No backup pass has run yet.");
  const id = await docIdOf(doc, "Reveal me");
  const folder = join(launched.userData, "TinyDocy Backups");
  expect(backupFiles(folder)).toEqual([]);
  // No mirror yet: main writes this one document, then reveals it.
  await showInFinder(doc, id);
  await expect
    .poll(async () =>
      (await diagnostics(launched.app)).some(
        (event) => event.event === "reveal" && event.target === "backup",
      ),
    )
    .toBe(true);
  expect(backupFiles(folder).filter((name) => name.endsWith(".md"))).toEqual([
    `Reveal me-${id.slice(0, 8)}.md`,
  ]);

  // Screenshots of the row menu: light, dark, and a phone-width window.
  const rowMenu = async (name: string) => {
    await doc
      .getByRole("tree", { name: "Library" })
      .locator(`[role="treeitem"][data-key="doc:${id}"] .lib-row`)
      .click({ button: "right" });
    await expect(
      doc.getByRole("menuitem", { name: /^Show in / }),
    ).toBeVisible();
    await shot(doc, name);
    await doc.keyboard.press("Escape");
  };
  await rowMenu("reveal-menu-light");
  const settings = await openStorage(launched);
  await settings.getByRole("tab", { name: "General" }).click();
  await settings.getByRole("radio", { name: "Dark" }).click();
  await rowMenu("reveal-menu-dark");
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.getURL().includes("/settings")) {
        window.setMinimumSize(300, 400);
        window.setSize(390, 844);
      }
  });
  await expect
    .poll(() => doc.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(390);
  await doc.getByRole("button", { name: "Show sidebar" }).click();
  await rowMenu("reveal-menu-dark-390");
  await doc.getByRole("button", { name: "Hide sidebar" }).click();
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.getURL().includes("/settings"))
        window.setSize(1280, 820);
  });
  await settings.getByRole("radio", { name: "Light" }).click();
  await settings.getByRole("tab", { name: "Storage" }).click();

  // A chosen folder that went away, and a document that has no file yet.
  const chosen = mkdtempSync(join(tmpdir(), "tinydocy-reveal-"));
  await stubFolder(launched.app, chosen);
  await settings.getByRole("button", { name: "Change…" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
    { timeout: 30_000 },
  );
  rmSync(chosen, { recursive: true, force: true });
  await launched.app.evaluate(({ dialog }) => {
    const g = globalThis as { __sheets?: string[] };
    g.__sheets = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string; detail: string };
      g.__sheets?.push(`${options.message} ${options.detail}`);
      return { response: 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  await showInFinder(doc, id);
  await expect
    .poll(() =>
      launched.app.evaluate(
        () => (globalThis as { __sheets?: string[] }).__sheets ?? [],
      ),
    )
    .toEqual([
      "“Reveal me” has no backup file yet. Backups aren't being written right now.",
    ]);
});

test("File › Export All… shows its progress in the window's pill, then a summary", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await write(doc, "Menu export", "From the File menu.");
  await createDocs(doc, 600);
  const parent = mkdtempSync(join(tmpdir(), "tinydocy-menu-export-"));
  const exportFromMenu = async () => {
    await stubFolder(launched.app, parent);
    await launched.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("export.all")?.click();
    });
  };

  // A long export: the pill shows determinate progress and Cancel.
  await exportFromMenu();
  const pill = doc.locator("[data-export-pill]");
  await expect(pill).toBeVisible({ timeout: 10_000 });
  await expect(pill).toContainText(/Exporting \d+ of 601…/);
  // A second File › Export All… meanwhile says one is running.
  await launched.app.evaluate(({ dialog, Menu }) => {
    const g = globalThis as { __running?: string[] };
    g.__running = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      g.__running?.push((args.at(-1) as { message: string }).message);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    Menu.getApplicationMenu()?.getMenuItemById("export.all")?.click();
  });
  await expect
    .poll(() =>
      launched.app.evaluate(
        () => (globalThis as { __running?: string[] }).__running ?? [],
      ),
    )
    .toEqual(["An export is already running."]);
  await expect(
    pill.getByRole("progressbar", { name: "Export all" }),
  ).toBeVisible();
  await expect(doc.locator("[data-status-pill]")).toHaveCount(0);
  await shot(doc, "export-pill-light");
  await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    await t.invoke("prefs.set", { appearance: "dark" });
  });
  await expect(doc.locator("html")).toHaveClass(/dark/);
  await shot(doc, "export-pill-dark");
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setMinimumSize(300, 400);
      window.setSize(390, 844);
    }
  });
  await expect
    .poll(() => doc.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(390);
  await shot(doc, "export-pill-dark-390");
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      window.setSize(1280, 820);
  });
  await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    await t.invoke("prefs.set", { appearance: "light" });
  });
  await pill.getByRole("button", { name: "Cancel export" }).click();
  await expect(pill).toBeHidden({ timeout: 30_000 });
  await expect(
    doc
      .locator("[data-status-pill]")
      .getByText(/^Export stopped\. \d+ of 601 documents were exported to /),
  ).toBeVisible();

  // Trash all but one, so the next export finishes at once.
  await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    const docs = (answer.value as { docs: { id: string; title: string }[] })
      .docs;
    for (const entry of docs)
      if (entry.title !== "Menu export")
        for (;;) {
          const trashed = await t.invoke("index.trashDoc", { id: entry.id });
          if (trashed.ok || trashed.error?.code !== "rate_limited") break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
  });
  await exportFromMenu();
  const summary = doc
    .locator("[data-status-pill]")
    .getByText(/^Exported 1 document to .*\(2\)\.$/);
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await shot(doc, "export-pill-summary-light");
  await doc
    .locator("[data-status-pill]")
    .getByRole("button", { name: /^Show in / })
    .click();
  await expect
    .poll(async () =>
      (await diagnostics(launched.app)).some(
        (event) => event.event === "reveal" && event.target === "export_all",
      ),
    )
    .toBe(true);
  const second = readdirSync(parent).find((name) => name.endsWith("(2)"));
  expect(readdirSync(join(parent, second as string))).toContain(
    "Menu export.md",
  );
});

test("after a reinstall the sheet offers the backup, and Restore brings it back (UX §5.1)", async () => {
  current = await launch();
  const first = current;
  await write(
    await documentWindow(first),
    "Reinstalled",
    "Kept in the backup.",
  );
  const settings = await openStorage(first);
  await settings.getByRole("button", { name: "Back up now" }).click();
  await expect(settings.getByTestId("backup-status")).toHaveText(
    /^Last backup: today, /,
    { timeout: 30_000 },
  );
  await first.app.close();
  // Uninstall and reinstall: the library goes, the backup folder stays.
  rmSync(join(first.userData, "library"), { recursive: true, force: true });

  current = await launch({ userData: first.userData });
  const launched = current;
  await launched.app.evaluate(({ dialog }) => {
    const g = globalThis as { __sheets?: string[] };
    g.__sheets = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as {
        message: string;
        detail: string;
        buttons: string[];
      };
      g.__sheets?.push(
        `${options.message} | ${options.detail} | ${options.buttons.join(" · ")}`,
      );
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  // §5.1 "After reinstall restore": the library, not a new document.
  const doc = await firstPage(launched.app);
  await doc.getByRole("navigation", { name: "Files" }).waitFor({
    timeout: 60_000,
  });
  await expect
    .poll(() =>
      launched.app.evaluate(
        () => (globalThis as { __sheets?: string[] }).__sheets ?? [],
      ),
    )
    .toEqual([
      expect.stringMatching(
        /^Restore your documents from the \d{1,2} [A-Z][a-z]{2} backup\? \| TinyDocy found 1 document in .*TinyDocy Backups\. \| Restore · Start Empty$/,
      ),
    ]);
  // The pill says so (also spoken: the live region keeps the words).
  await expect(
    doc.getByRole("status").filter({
      hasText: /^Restored 1 document from the \d{1,2} [A-Z][a-z]{2} backup\.$/,
    }),
  ).toHaveCount(1, { timeout: 30_000 });
  await expect(
    doc.getByRole("tree", { name: "Library" }).getByRole("treeitem", {
      name: "Reinstalled",
    }),
  ).toBeVisible();
  await shot(doc, "reinstall-restored-light");
  await doc.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    await t.invoke("prefs.set", { appearance: "dark" });
  });
  await expect(doc.locator("html")).toHaveClass(/dark/);
  await shot(doc, "reinstall-restored-dark");
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setMinimumSize(300, 400);
      window.setSize(390, 844);
    }
  });
  await expect
    .poll(() => doc.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(390);
  await shot(doc, "reinstall-restored-dark-390");
});
