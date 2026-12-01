/**
 * File operations in the packaged app (P2.8b): Import (Markdown, `.txt`,
 * `.tinydoc`), Open With, Export with Show in Finder, opening a backup of
 * a document you already have, and a document's daily snapshots shown
 * read-only. The native dialogs are stubbed from Playwright in main
 * (`dialog.*` on the `electron` module), so no window ever waits on a
 * person; `TINYDOCY_EXTERNAL_OPEN=log` keeps Show in Finder from opening
 * a file manager.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

type SidebarRow = { id: string; title: string; folderId: string | null };

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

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

async function stored(page: Page): Promise<SidebarRow[]> {
  return page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    if (!answer.ok) throw new Error(answer.error?.code);
    return (answer.value as { docs: SidebarRow[] }).docs;
  });
}

/** The next open dialog answers with `paths`. */
function stubOpen(app: ElectronApplication, paths: string[]) {
  return app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: picked,
    })) as typeof dialog.showOpenDialog;
  }, paths);
}

function stubSave(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath,
    })) as typeof dialog.showSaveDialog;
  }, path);
}

/** The backup question answers with button `response`; its text is kept. */
function stubMessageBox(app: ElectronApplication, response: number) {
  return app.evaluate(({ dialog }, answer) => {
    const g = globalThis as { __askedMessages?: string[] };
    g.__askedMessages = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string };
      g.__askedMessages?.push(options.message);
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}

const asked = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as { __askedMessages?: string[] }).__askedMessages ?? [],
  );

const files = (page: Page) => page.getByRole("navigation", { name: "Files" });
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();

async function rowMenu(page: Page, id: string) {
  await tree(page)
    .locator(`[role="treeitem"][data-key="doc:${id}"] .lib-row`)
    .click({ button: "right" });
}

function fixtures() {
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-files-"));
  const md = join(dir, "notes.md");
  writeFileSync(
    md,
    "---\ntitle: Trip notes\ntags: [travel]\n---\n\nPack **light**. [bad](javascript:alert(1))\n",
  );
  const txt = join(dir, "Shopping.txt");
  writeFileSync(txt, "milk\neggs\n");
  const docx = join(dir, "report.docx");
  writeFileSync(docx, "PK");
  return { dir, md, txt, docx };
}

test.beforeAll(() => mkdirSync(RESULTS, { recursive: true }));

test("import, export with Show in Finder, and opening a backup you have", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 }).catch(() => {});
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const { dir, md, txt, docx } = fixtures();

  // Import… in the sidebar: one Markdown file opens in this window.
  await stubOpen(app, [md]);
  await files(page).getByRole("button", { name: "Import…" }).click();
  await expect(titleHeading(page)).toHaveText("Trip notes", {
    timeout: 15_000,
  });
  await expect(page.locator(EDITOR).first()).toContainText("Pack light.");
  await expect(page.locator(`${EDITOR} a`)).toHaveCount(0);
  await expect(page.getByText("Imported “notes.md”.").first()).toBeVisible();
  await expect
    .poll(async () => (await stored(page)).map((d) => d.title))
    .toContain("Trip notes");
  const trip = (await stored(page)).find((d) => d.title === "Trip notes");
  expect(trip).toBeTruthy();
  await shot(page, "files-imported");

  // A mixed pick: the text file imports, the damaged Word file is reported.
  await stubOpen(app, [txt, docx]);
  await files(page).getByRole("button", { name: "Import…" }).click();
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 15_000 });
  await expect(report).toContainText("Imported 1 of 2 files.");
  await expect(report).toContainText(
    "report.docx: damaged, or not a Word document.",
  );
  await shot(page, "files-import-report");
  await report.getByRole("button", { name: "OK" }).click();
  await expect
    .poll(async () => (await stored(page)).map((d) => d.title))
    .toContain("Shopping");

  // Export as TinyDocy Document… writes a TINYDOC2 file; the pill reveals it.
  const exported = join(dir, "Trip notes.tinydoc");
  await stubSave(app, exported);
  await rowMenu(page, trip?.id as string);
  await page
    .getByRole("menuitem", { name: "Export as TinyDocy Document…" })
    .click();
  const pill = page.getByText("Exported “Trip notes.tinydoc”.").first();
  await expect(pill).toBeVisible({ timeout: 15_000 });
  expect(readFileSync(exported).subarray(0, 8).toString()).toBe("TINYDOC2");
  await page
    .getByRole("button", { name: /^Show in (Finder|File Explorer|Files):/ })
    .click();
  await expect
    .poll(async () =>
      (await diagnostics(app)).some(
        (e) => e.event === "reveal" && e.target === "export",
      ),
    )
    .toBe(true);

  // Export as Markdown… round-trips the front matter title.
  const exportedMd = join(dir, "Trip notes.md");
  await stubSave(app, exportedMd);
  await rowMenu(page, trip?.id as string);
  await page.getByRole("menuitem", { name: "Export as Markdown…" }).click();
  await expect(page.getByText("Exported “Trip notes.md”.").first()).toBeVisible(
    {
      timeout: 15_000,
    },
  );
  expect(readFileSync(exportedMd, "utf8")).toMatch(
    /^---\ntitle: "?Trip notes"?\n/,
  );

  // Importing that backup again asks; Open Current imports nothing.
  const before = (await stored(page)).length;
  await stubMessageBox(app, 0);
  await stubOpen(app, [exported]);
  await files(page).getByRole("button", { name: "Import…" }).click();
  await expect
    .poll(() => asked(app))
    .toEqual([
      expect.stringMatching(
        /^This is a backup of “Trip notes” from \d+ \w{3}\.$/,
      ),
    ]);
  await expect(titleHeading(page)).toHaveText("Trip notes");
  expect((await stored(page)).length).toBe(before);

  // Open as Separate Copy makes a new document.
  await stubMessageBox(app, 1);
  await stubOpen(app, [exported]);
  await files(page).getByRole("button", { name: "Import…" }).click();
  await expect.poll(async () => (await stored(page)).length).toBe(before + 1);

  // The library folder, through the guarded channel (Settings › Storage, P2.9b).
  const reveal = await page.evaluate(() =>
    (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
      "shell.reveal",
      { target: "library" },
    ),
  );
  expect(reveal).toEqual({ ok: true, value: { shown: true } });
  // A path is never accepted.
  const refused = await page.evaluate(() =>
    (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
      "shell.reveal",
      { path: "/etc/passwd" },
    ),
  );
  expect(refused).toMatchObject({
    ok: false,
    error: { code: "invalid_argument" },
  });
});

test("a file that makes the Markdown parser crawl is stopped; the window stays responsive", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const { dir } = fixtures();
  // Quadratic in Tiptap's tokenizers: never finishes at this size.
  const evil = join(dir, "evil.md");
  writeFileSync(evil, "*a ".repeat(300_000));
  await stubOpen(app, [evil]);
  const started = Date.now();
  await files(page).getByRole("button", { name: "Import…" }).click();
  // While the worker grinds, the renderer thread answers at once.
  for (let i = 0; i < 5; i++) {
    const before = Date.now();
    await page.evaluate(() => document.title);
    expect(Date.now() - before).toBeLessThan(1_000);
    await page.waitForTimeout(500);
  }
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 40_000 });
  await expect(report).toContainText("“evil.md” wasn't imported.");
  await expect(report).toContainText("evil.md: took too long to convert.");
  expect(Date.now() - started).toBeLessThan(35_000);
});

test("a file opened with the app is imported and opened", async () => {
  const { md } = fixtures();
  current = await launch({ args: [md] });
  const page = await firstPage(current.app);
  await expect(titleHeading(page)).toHaveText("Trip notes", {
    timeout: 60_000,
  });
  await expect
    .poll(async () => (await stored(page)).map((d) => d.title))
    .toContain("Trip notes");
});

test("a document's daily snapshots open read-only", async () => {
  current = await launch();
  let page = await firstPage(current.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Snapshot me");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Words from yesterday.");
  await expect(
    tree(page).getByRole("treeitem", { name: /Snapshot me/ }),
  ).toBeVisible({ timeout: 15_000 });
  const doc = (await stored(page)).find((d) => d.title === "Snapshot me");
  const { userData } = current;
  await current.app.close();
  current = null;

  // Yesterday's daily copy: the library as it was at that quit.
  const library = join(userData, "library");
  mkdirSync(join(library, "daily"), { recursive: true });
  const day = new Date(Date.now() - 86_400_000);
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  copyFileSync(
    join(library, "library.sqlite"),
    join(library, "daily", `library-${date}.sqlite`),
  );

  current = await launch({ userData });
  page = await firstPage(current.app);
  await expect(titleHeading(page)).toHaveText("Snapshot me", {
    timeout: 60_000,
  });
  await page.locator(`${EDITOR} p`).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Words from today.");

  await rowMenu(page, doc?.id as string);
  await page.getByRole("menuitem", { name: "Daily Snapshots…" }).click();
  const dialog = page.getByTestId("snapshots-dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("option", { name: /Yesterday/ }),
  ).toHaveAttribute("aria-selected", "true");
  const preview = dialog.getByTestId("snapshot-preview");
  await expect(preview).toContainText("Words from yesterday.");
  await expect(preview).not.toContainText("Words from today.");
  await expect(preview.locator("[contenteditable]")).toHaveCount(0);
  await shot(page, "files-snapshots");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // The open document kept today's edit.
  await expect(page.locator(EDITOR).first()).toContainText("Words from today.");

  // Restore This Version (P2.9b, UX §5.5): yesterday's content comes back
  // as one edit, and the pill's Undo brings today's back in one step.
  await rowMenu(page, doc?.id as string);
  await page.getByRole("menuitem", { name: "Daily Snapshots…" }).click();
  await expect(dialog.getByTestId("snapshot-preview")).toContainText(
    "Words from yesterday.",
  );
  await dialog.getByRole("button", { name: "Restore This Version" }).click();
  await expect(dialog).toBeHidden();
  const editor = page.locator(EDITOR).first();
  await expect(editor).not.toContainText("Words from today.");
  await expect(editor).toContainText("Words from yesterday.");
  const pill = page.locator("[data-status-pill]");
  await expect(pill).toContainText(
    "Restored “Snapshot me” to how it was yesterday.",
  );
  await pill.getByRole("button", { name: "Undo" }).click();
  await expect(editor).toContainText("Words from today.");
});

/**
 * Design review (DESIGN_SHOTS=<dir>): the import report, the Library's
 * empty state with Import…, the row menu and the daily snapshots, light
 * and dark, at desktop width and 390 px.
 */
test("design screenshots", async () => {
  test.skip(!process.env.DESIGN_SHOTS, "set DESIGN_SHOTS=<dir>");
  current = await launch();
  const { app, userData } = current;
  let page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Q4 plan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Goals for the quarter: ship the desktop beta.");
  await expect(
    tree(page).getByRole("treeitem", { name: /Q4 plan/ }),
  ).toBeVisible({
    timeout: 15_000,
  });
  const doc = (await stored(page)).find((d) => d.title === "Q4 plan");
  await current.app.close();
  current = null;
  const library = join(userData, "library");
  mkdirSync(join(library, "daily"), { recursive: true });
  for (const back of [1, 2]) {
    const day = new Date(Date.now() - back * 86_400_000);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    copyFileSync(
      join(library, "library.sqlite"),
      join(library, "daily", `library-${date}.sqlite`),
    );
  }
  current = await launch({ userData });
  page = await firstPage(current.app);
  const theApp = current.app;
  await expect(titleHeading(page)).toHaveText("Q4 plan", { timeout: 60_000 });

  const variants = async (name: string) => {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const width of [1280, 390]) {
        await theApp.evaluate(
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
    await theApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 820);
    });
    await page.waitForTimeout(300);
  };

  // The row menu with Export and Daily Snapshots.
  await theApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820),
  );
  await rowMenu(page, doc?.id as string);
  await shot(page, "files-row-menu-light-1280");
  await page.keyboard.press("Escape");

  await rowMenu(page, doc?.id as string);
  await page.getByRole("menuitem", { name: "Daily Snapshots…" }).click();
  await expect(page.getByTestId("snapshot-preview")).toContainText("Goals");
  await variants("files-snapshots");
  await page.getByRole("button", { name: "Cancel" }).click();

  const { md, docx } = fixtures();
  await stubOpen(theApp, [md, docx]);
  await files(page).getByRole("button", { name: "Import…" }).click();
  await expect(page.getByTestId("import-report")).toBeVisible({
    timeout: 15_000,
  });
  await variants("files-import-report");
  await page.getByRole("button", { name: "OK" }).click();

  // An empty folder: New Document and Import….
  await theApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820),
  );
  await page.getByRole("button", { name: "New Folder" }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Inbox");
  await page.keyboard.press("Enter");
  await tree(page).getByRole("treeitem", { name: "Inbox" }).click();
  await expect(
    page.getByRole("button", { name: "Import…" }).last(),
  ).toBeVisible();
  await variants("files-empty-folder");
});
