/**
 * The import engine in the packaged app (IM1; onboarding §5.1, §5.2):
 * the preflight sheet for more than ten files, the report sheet (links
 * between notes kept as text, an unsupported file, an oversized file, an
 * image resolved inside the pick), duplicate skip on a second import, the
 * single-file "imported before" sheet, and Cancel with Move Them to Trash.
 * The native open dialog is stubbed from Playwright in main.
 *
 * `DESIGN_SHOTS=<dir>` copies each sheet's screenshots there, in light and
 * dark, at desktop width and 390 px.
 */

import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  truncateSync,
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
import { strToU8, zipSync } from "fflate";

import { docxFixture } from "../helpers/docx-fixture";
import { firstPage, type Launched, launch, ROOT } from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};
type SidebarRow = {
  id: string;
  title: string;
  folderId: string | null;
  trashedAt?: number | null;
};

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

/** A 1×1 PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function save(page: Page, name: string): Promise<void> {
  const path = join(RESULTS, `${name}.png`);
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

/** Light and dark, at desktop width and at 390 px. */
async function shots(page: Page, name: string): Promise<void> {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 820 });
    await save(page, `${name}-${scheme}`);
    await page.setViewportSize({ width: 390, height: 780 });
    await save(page, `${name}-${scheme}-390`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 820 });
}

async function stored(page: Page): Promise<SidebarRow[]> {
  return page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    if (!answer.ok) throw new Error(answer.error?.code);
    return (answer.value as { docs: SidebarRow[] }).docs;
  });
}

function stubOpen(app: ElectronApplication, paths: string[]) {
  return app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: picked,
    })) as typeof dialog.showOpenDialog;
  }, paths);
}

const files = (page: Page) => page.getByRole("navigation", { name: "Files" });
const importButton = (page: Page) =>
  files(page).getByRole("button", { name: "Import…" });

/** Twelve notes that link to each other, one using a picked image, and two files that won't import. */
function vault() {
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-im1-"));
  const notes: string[] = [];
  for (let i = 1; i <= 12; i += 1) {
    const name = `Note ${String(i).padStart(2, "0")}.md`;
    const body =
      i === 1
        ? "---\ntitle: First note\ntags: [vault]\naliases: [one]\n---\n\nSee [[Note 02]] and ==this== part[^1].\n\n![](pic.png)\n\n> [!tip] Remember\n> Pack light.\n\n[^1]: A footnote.\n"
        : `# Note ${i}\n\nBack to [[Note 01|the first]].\n`;
    const path = join(dir, name);
    writeFileSync(path, body);
    notes.push(path);
  }
  const pic = join(dir, "pic.png");
  writeFileSync(pic, PNG);
  const huge = join(dir, "huge.md");
  writeFileSync(huge, "x".repeat(2 * 1024 * 1024));
  const pdf = join(dir, "report.pdf");
  writeFileSync(pdf, "%PDF-1.4");
  return { dir, notes, pic, huge, pdf };
}

test.beforeAll(() => mkdirSync(RESULTS, { recursive: true }));

test("preflight, report, duplicate skip and the imported-before sheet", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const { notes, pic, huge, pdf } = vault();
  const before = (await stored(page)).length;

  // More than ten files: the preflight sheet first.
  await stubOpen(app, [...notes, pic, huge, pdf]);
  await importButton(page).click();
  const preflight = page.getByTestId("import-preflight");
  await expect(preflight).toBeVisible({ timeout: 20_000 });
  await expect(preflight).toContainText("Import 15 files?");
  await expect(preflight).toContainText("12 documents");
  await expect(preflight).toContainText("1 image used by them");
  await expect(preflight).toContainText("2 files will be skipped (MD, PDF)");
  await shots(page, "import-preflight");
  await preflight.getByRole("button", { name: "Import" }).click();

  // Something changed or was skipped: the report sheet.
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText("Imported 12 of 15 files.");
  await expect(report).toContainText(
    "12 links between notes were kept as text, like [[Note 02]].",
  );
  await expect(report).toContainText(
    "1 property other than title, tags and dates wasn't imported.",
  );
  await expect(report).toContainText(
    "report.pdf: this file type isn't supported.",
  );
  await expect(report).toContainText(
    "huge.md: too large to import (2 MB; the limit is 1 MB).",
  );
  await shots(page, "import-report");
  await report.getByRole("button", { name: "OK" }).click();
  await expect.poll(async () => (await stored(page)).length).toBe(before + 12);
  const first = (await stored(page)).find((d) => d.title === "First note");
  expect(first).toBeTruthy();

  // The first note: highlight, footnote, callout and the picked image.
  await files(page).getByText("First note").first().click();
  const editor = page.locator(EDITOR).first();
  await expect(editor.locator("h1").first()).toHaveText("First note");
  await expect(editor.locator("mark")).toHaveText("this");
  await expect(editor.locator("sup")).toHaveText("1");
  await expect(editor.locator("blockquote strong")).toHaveText("Tip: Remember");
  await expect(editor).toContainText("[[Note 02]]");
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(editor.locator("h2")).toHaveText("Notes");

  // The same files again: found by their hashes and skipped.
  await stubOpen(app, [...notes, pdf]);
  await importButton(page).click();
  await expect(preflight).toBeVisible({ timeout: 20_000 });
  await expect(preflight).toContainText(
    "12 of these were imported before. Import them again",
  );
  await preflight.getByRole("button", { name: "Import" }).click();
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText(
    "12 files were imported before, so they were skipped.",
  );
  await report.getByRole("button", { name: "OK" }).click();
  expect((await stored(page)).length).toBe(before + 12);

  // One file imported before: open it, or import it again.
  await stubOpen(app, [notes[0]]);
  await importButton(page).click();
  const already = page.getByTestId("import-already");
  await expect(already).toBeVisible({ timeout: 20_000 });
  await expect(already).toContainText(
    "“Note 01.md” was imported before, as “First note”",
  );
  await shots(page, "import-already");
  await already.getByRole("button", { name: "Open It" }).click();
  await expect(editor.locator("h1").first()).toHaveText("First note");
  expect((await stored(page)).length).toBe(before + 12);
});

test("Cancel stops the import; Move Them to Trash and Undo", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-im1-cancel-"));
  const paths: string[] = [];
  // Large enough that each one takes a moment in the worker.
  const body = `# Long\n\n${"A paragraph of **ordinary** prose, with a [link](https://example.com).\n\n".repeat(400)}`;
  for (let i = 0; i < 300; i += 1) {
    const path = join(dir, `Doc ${i}.md`);
    writeFileSync(path, body.replace("Long", `Long ${i}`));
    paths.push(path);
  }
  const before = (await stored(page)).length;
  await stubOpen(app, paths);
  await importButton(page).click();
  const preflight = page.getByTestId("import-preflight");
  await expect(preflight).toBeVisible({ timeout: 60_000 });
  await preflight.getByRole("button", { name: "Import" }).click();

  const pill = page.getByTestId("import-progress");
  await expect(pill).toBeVisible({ timeout: 20_000 });
  await expect(pill.getByRole("progressbar")).toHaveAttribute(
    "aria-valuetext",
    /^\d+ of 300$/,
  );
  await shots(page, "import-progress");
  await pill.getByRole("button", { name: "Cancel" }).click();

  const cancelled = page.getByTestId("import-cancelled");
  await expect(cancelled).toBeVisible({ timeout: 30_000 });
  await expect(cancelled).toContainText("Import stopped.");
  await expect(cancelled).toContainText(/\d+ of 300 documents were imported\./);
  await shots(page, "import-cancelled");
  const imported = (await stored(page)).length - before;
  expect(imported).toBeGreaterThan(0);
  expect(imported).toBeLessThan(300);

  await cancelled.getByRole("button", { name: "Move Them to Trash" }).click();
  await expect(
    page.getByText(/^Moved \d+ documents? to Trash\.$/).first(),
  ).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await stored(page)).length).toBe(before);
  await page.getByRole("button", { name: /^Undo: Moved/ }).click();
  await expect
    .poll(async () => (await stored(page)).length, { timeout: 15_000 })
    .toBe(before + imported);
});

test("a Word file: title, heading, table, footnote and image; its comment is counted (IM3)", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-im3-"));
  const path = join(dir, "Report.docx");
  writeFileSync(path, docxFixture({ link: "javascript:alert(1)" }));
  await stubOpen(app, [path]);
  await importButton(page).click();

  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText("Imported 1 of 1 file.");
  await expect(report).toContainText("1 Word comment wasn't imported.");
  await shots(page, "import-docx-report");
  await report.getByRole("button", { name: "OK" }).click();

  const editor = page.locator(EDITOR).first();
  await expect(editor.locator("h1").first()).toHaveText("Quarterly report", {
    timeout: 15_000,
  });
  await expect(editor.locator("h1").nth(1)).toHaveText("Goals");
  await expect(editor.locator("strong").first()).toHaveText("Bold");
  await expect(editor.locator("sup")).toHaveText("1");
  await expect(editor.locator("table td").first()).toHaveText("A1");
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(editor.locator("h2")).toHaveText("Notes");
  await expect(editor).toContainText("The footnote text.");
  // mammoth's javascript: link is text only after the sanitiser.
  await expect(editor).toContainText("the link");
  await expect(editor.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(editor).not.toContainText("A comment");
});

const tree = (page: Page) => page.getByRole("tree", { name: "Library" });

test("an Obsidian vault folder, a zip, and a zip bomb (IM2)", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const base = mkdtempSync(join(tmpdir(), "tinydocy-im2-"));
  const vault = join(base, "Vault");
  mkdirSync(join(vault, "Notes"), { recursive: true });
  mkdirSync(join(vault, "attachments"));
  mkdirSync(join(vault, ".obsidian"));
  writeFileSync(join(vault, ".obsidian", "app.json"), "{}");
  writeFileSync(
    join(vault, "Home.md"),
    "# Home\n\nSee [[Ideas]].\n\n![[pic.png]]\n",
  );
  writeFileSync(join(vault, "Notes", "Ideas.md"), "# Ideas\n\nA thought.\n");
  writeFileSync(join(vault, "attachments", "pic.png"), PNG);
  // A link out of the vault is never followed.
  const outside = join(base, "secret.md");
  writeFileSync(outside, "# Secret\n");
  symlinkSync(outside, join(vault, "Notes", "secret.md"));

  // macOS's Import… dialog answers with the folder itself.
  await stubOpen(app, [vault]);
  await importButton(page).click();
  const preflight = page.getByTestId("import-preflight");
  await expect(preflight).toBeVisible({ timeout: 20_000 });
  await expect(preflight).toContainText("Import 3 files from “Vault”?");
  await expect(preflight).toContainText(
    "They'll go into a new folder, “Vault”.",
  );
  await expect(preflight).toContainText("2 documents");
  await shots(page, "import-vault-preflight");
  await preflight.getByRole("button", { name: "Import" }).click();
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText("Imported 2 of 3 files into “Vault”.");
  await expect(report).toContainText(
    "1 link between notes was kept as text, like [[Ideas]].",
  );
  await report.getByRole("button", { name: "Show Folder" }).click();
  await expect(tree(page).getByText("Vault", { exact: true })).toBeVisible();
  const titles = (await stored(page)).map((d) => d.title);
  expect(titles).toEqual(expect.arrayContaining(["Home", "Ideas"]));
  expect(titles).not.toContain("Secret");
  const home = (await stored(page)).find((d) => d.title === "Home");
  expect(home?.folderId).toBeTruthy();
  // Imports stay out of Recent; Show Folder lists the vault's documents.
  await page
    .getByRole("grid", { name: "Vault" })
    .getByRole("gridcell", { name: "Home", exact: true })
    .click();
  await expect(page.locator(EDITOR).first().locator("img")).toHaveCount(1, {
    timeout: 15_000,
  });

  // A zip of a folder: its contents go into a folder named after it.
  const zipPath = join(base, "Trip.zip");
  writeFileSync(
    zipPath,
    zipSync({
      "Trip/Plan.md": strToU8("# Plan\n\nPack light.\n"),
      "Trip/Day 1.md": strToU8("# Day 1\n\nArrive.\n"),
    }),
  );
  await stubOpen(app, [zipPath]);
  await importButton(page).click();
  await expect(preflight).toBeVisible({ timeout: 20_000 });
  await expect(preflight).toContainText("Import 2 files from “Trip”?");
  await preflight.getByRole("button", { name: "Import" }).click();
  await expect(
    page.getByText("Imported 2 documents into “Trip”.").first(),
  ).toBeVisible({ timeout: 30_000 });
  await expect(tree(page).getByText("Trip", { exact: true })).toBeVisible();

  // A bomb: refused before anything inflates.
  const bomb = join(base, "Export.zip");
  writeFileSync(bomb, zipSync({ "a.md": new Uint8Array(16 * 1024 * 1024) }));
  const before = (await stored(page)).length;
  await stubOpen(app, [bomb]);
  await importButton(page).click();
  const refused = page.getByTestId("import-refused");
  await expect(refused).toBeVisible({ timeout: 20_000 });
  await expect(refused).toContainText("“Export.zip” is too large to import.");
  await shots(page, "import-zip-refused");
  await refused.getByRole("button", { name: "OK" }).click();
  expect((await stored(page)).length).toBe(before);
});

/** The window with the library, for the zip cap tests. */
async function openLibraryWindow() {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return { app, page };
}

const MiB = 1024 * 1024;

test("a zip over the 200 MiB cap is refused before it is read (IM2)", async () => {
  const { app, page } = await openLibraryWindow();
  const base = mkdtempSync(join(tmpdir(), "tinydocy-im2-cap-"));
  // Main refuses on the file's size alone: a sparse file is enough.
  const over = join(base, "Huge.zip");
  writeFileSync(over, "");
  truncateSync(over, 201 * MiB);
  await stubOpen(app, [over]);
  await importButton(page).click();
  const refused = page.getByTestId("import-refused");
  await expect(refused).toBeVisible({ timeout: 60_000 });
  await expect(refused).toContainText("“Huge.zip” is too large to import.");
  await expect(refused).toContainText("It holds more than 200 MB.");
});

test("a zip near the 200 MiB cap crosses to the window in one reply (IM2)", async () => {
  // About 200 MB of random bytes on disk and in memory: Linux runners only.
  test.skip(process.platform !== "linux", "Linux only: a 190 MB fixture");
  test.setTimeout(240_000);
  const { app, page } = await openLibraryWindow();
  const base = mkdtempSync(join(tmpdir(), "tinydocy-im2-cap-"));
  // Random bytes don't compress: the zip is about as large as they are,
  // in pieces under the 64 MiB entry cap.
  const entries: Parameters<typeof zipSync>[0] = {
    "Big/note.md": strToU8("# Big note\n\nInside a large zip.\n"),
  };
  for (let left = 190 * MiB, i = 0; left > 0; left -= 60 * MiB, i += 1)
    entries[`Big/blob${i}.bin`] = [
      new Uint8Array(randomBytes(Math.min(left, 60 * MiB))),
      { level: 0 },
    ];
  const near = join(base, "Big.zip");
  writeFileSync(near, zipSync(entries));
  await stubOpen(app, [near]);
  await importButton(page).click();
  const preflight = page.getByTestId("import-preflight");
  await expect(preflight).toBeVisible({ timeout: 120_000 });
  await preflight.getByRole("button", { name: "Import" }).click();
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText("Imported 1 of 5 files into “Big”.");
  await report.getByRole("button", { name: "OK" }).click();
  expect((await stored(page)).map((d) => d.title)).toContain("Big note");
});
