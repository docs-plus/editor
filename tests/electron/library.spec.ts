/**
 * The library in the packaged app (P2.7 on desktop): the shared files
 * sidebar, lists and Quick Open on the SQLite library, renderer → preload
 * → main → storage worker, and the editor on the document they open.
 * Needs no sync server: every document here is Local.
 *
 * Screenshots for the design review land in `test-results-electron/`
 * (`library-*.png`); `DESIGN_SHOTS=<dir>` also copies them there.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import {
  bridgeReady,
  diagnostics,
  firstPage,
  type Launched,
  launch,
  ROOT,
} from "./helpers";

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
  kind: string;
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

/** What storage holds, read through the bridge (main → worker). */
async function stored(page: Page) {
  return page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    if (!answer.ok) throw new Error(answer.error?.code);
    return answer.value as {
      docs: SidebarRow[];
      folders: { id: string; name: string; parentId: string | null }[];
    };
  });
}

const files = (page: Page) => page.getByRole("navigation", { name: "Files" });
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();

async function setSize(launched: Launched, width: number, height: number) {
  await launched.app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(320, 400);
      window.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

test("the files sidebar, lists and Quick Open run on the SQLite library", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  await setSize(launched, 1280, 820);

  // First launch, empty library: a new document opens beside the sidebar.
  await expect(files(page)).toBeVisible({ timeout: 60_000 });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Q4 plan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Goals for the quarter: ship the desktop beta.");
  // The title reaches the library from the content (G4), then the tree.
  await expect(
    tree(page).getByRole("treeitem", { name: /Q4 plan/ }),
  ).toBeVisible({ timeout: 15_000 });
  const plan = (await stored(page)).docs.find((d) => d.title === "Q4 plan");
  expect(plan).toBeTruthy();

  // New Folder from the sidebar, named in place.
  await page.getByRole("button", { name: "New Folder" }).click();
  const name = page.getByRole("textbox", { name: "Folder name" });
  await name.fill("Work");
  await page.keyboard.press("Enter");
  await expect(
    tree(page).getByRole("treeitem", { name: "Work" }),
  ).toBeVisible();
  await expect
    .poll(async () => (await stored(page)).folders.map((f) => f.name))
    .toEqual(["Work"]);
  const work = (await stored(page)).folders[0];

  // Move to… from the row's menu.
  await tree(page)
    .locator(`[role="treeitem"][data-key="doc:${plan?.id}"] .lib-row`)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move “Q4 plan”" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("treeitem", { name: "Work" }).click();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((d) => d.id === plan?.id)?.folderId,
    )
    .toBe(work.id);

  // ⌘N / Ctrl+N: a second document, opened in this window.
  await page.locator(EDITOR).first().click();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Budget");
  await expect(
    tree(page).getByRole("treeitem", { name: /Budget/ }),
  ).toBeVisible({ timeout: 15_000 });

  // Rename from the sidebar edits the title heading (G4).
  const budget = (await stored(page)).docs.find((d) => d.title === "Budget");
  const budgetRow = tree(page).locator(
    `[role="treeitem"][data-key="doc:${budget?.id}"]`,
  );
  await budgetRow.focus();
  await page.keyboard.press("F2");
  const field = page.getByRole("textbox", { name: "Title" });
  await field.fill("Budget 2027");
  await page.keyboard.press("Enter");
  await expect(titleHeading(page)).toHaveText("Budget 2027");
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((d) => d.id === budget?.id)?.title,
    )
    .toBe("Budget 2027");

  // Quick Open finds the first document and opens it here.
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type("q4");
  await expect(page.getByRole("option", { name: /^Q4 plan/ })).toBeVisible();
  await shot(page, "library-quick-open");
  await page.keyboard.press("Enter");
  await expect(titleHeading(page)).toHaveText("Q4 plan");
  await expect(page.locator(`${EDITOR}`).first()).toContainText(
    "Goals for the quarter",
  );
  await shot(page, "library-document");

  // The Library list, with the folder and the root document.
  await files(page)
    .getByRole("button", { name: "Library", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(
    page.getByRole("grid").locator('[role="row"][data-key]'),
  ).toHaveCount(2);
  await shot(page, "library-list");

  // Move to Trash from the tree, then the Trash list.
  await budgetRow.focus();
  await page.keyboard.press("Delete");
  await expect(budgetRow).toHaveCount(0);
  await expect
    .poll(async () =>
      (await stored(page)).docs.some((d) => d.id === budget?.id),
    )
    .toBe(false);
  await files(page)
    .getByRole("button", { name: /^Trash/ })
    .click();
  await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
  await expect(
    page.getByRole("grid").getByRole("row", { name: /^Budget 2027 Library/ }),
  ).toBeVisible();
  await expect(page.getByRole("status").last()).toContainText(
    "Moved “Budget 2027” to Trash.",
  );
  await shot(page, "library-trash");

  // A narrow window: the sidebar becomes an overlay behind a toggle.
  await setSize(launched, 390, 844);
  await expect(files(page)).toBeHidden();
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(files(page)).toBeVisible();
  await shot(page, "library-narrow");

  // The status pill stays on one line and off the search field and the
  // Trash row (the overlay's top and footer).
  const planRow = tree(page).locator(
    `[role="treeitem"][data-key="doc:${plan?.id}"]`,
  );
  await planRow.focus();
  await page.keyboard.press("Delete");
  const pill = page.locator('[data-status-pill="shell"]');
  await expect(pill).toContainText("Moved “Q4 plan” to Trash.");
  const box = await pill.boundingBox();
  const search = await files(page).locator(".lib-search").boundingBox();
  const trashRow = await files(page)
    .getByRole("button", { name: /^Trash/ })
    .boundingBox();
  if (!box || !search || !trashRow) throw new Error("no layout");
  expect(box.height).toBeLessThan(48);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  const clear = (a: typeof box, b: typeof box) =>
    a.y + a.height <= b.y || b.y + b.height <= a.y;
  expect(clear(box, search)).toBe(true);
  expect(clear(box, trashRow)).toBe(true);
  await shot(page, "library-narrow-pill");
  await pill.getByRole("button", { name: /^Undo/ }).click();
  await expect(planRow).toHaveCount(1);
});

test("the library and the last document come back after a relaunch", async () => {
  current = await launch();
  const first = await firstPage(current.app);
  await first.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(first).click();
  await first.keyboard.type("Kept");
  await expect(tree(first).getByRole("treeitem", { name: /Kept/ })).toBeVisible(
    { timeout: 15_000 },
  );
  const { userData } = current;
  await current.app.close();
  current = null;

  current = await launch({ userData });
  const page = await firstPage(current.app);
  await expect(titleHeading(page)).toHaveText("Kept", { timeout: 60_000 });
  await expect(
    tree(page).getByRole("treeitem", { name: /Kept/ }),
  ).toHaveAttribute("aria-current", /.+/);
});

/**
 * Watches the editor from before it mounts: when it first appears, when it
 * first is editable (`performance.now()`), and whether the Trash notice
 * shows (#480).
 */
async function watchEditor(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: { mounted?: number; editable?: number } = {};
    (window as unknown as { __editorSeen: typeof seen }).__editorSeen = seen;
    const check = () => {
      const editor = document.querySelector(".tiptap");
      if (!editor) return;
      seen.mounted ??= performance.now();
      if (editor.getAttribute("contenteditable") === "true")
        seen.editable ??= performance.now();
    };
    check();
    new MutationObserver(check).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["contenteditable"],
    });
  });
}

const editorSeen = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __editorSeen: { mounted?: number; editable?: number };
        }
      ).__editorSeen,
  );

/**
 * Relaunches with the library refused until the spec brings it up
 * (`TINYDOCY_TEST_LIBRARY_DOWN`): the window's first library load fails,
 * so it opens its document with no lists to tell it what is in Trash.
 */
async function relaunchWithoutLibrary(userData: string): Promise<Page> {
  current = await launch({
    userData,
    env: { TINYDOCY_TEST_LIBRARY_DOWN: "1" },
  });
  const page = await firstPage(current.app);
  await watchEditor(page);
  return page;
}

test("a document in Trash reopened at launch never takes an edit, library or not (#480)", async () => {
  current = await launch();
  const first = await firstPage(current.app);
  await first.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(first).click();
  await first.keyboard.type("Binned");
  const row = tree(first).getByRole("treeitem", { name: /Binned/ });
  await expect(row).toBeVisible({ timeout: 15_000 });
  // Trashed while open: the window keeps it, read-only, and reopens it.
  await row.focus();
  await first.keyboard.press("Delete");
  await expect(first.getByText("is in Trash. Restore it")).toBeVisible();
  const { userData } = current;
  await current.app.close();
  current = null;

  const page = await relaunchWithoutLibrary(userData);
  const editor = page.locator(".tiptap").first();
  await editor.waitFor({ timeout: 60_000 });
  await expect(
    page.getByText("This document is in Trash. Restore it to keep editing."),
  ).toBeVisible();
  // No library: the sidebar lists nothing, so storage's answer decided.
  await expect(tree(page).getByRole("treeitem")).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await page.locator(".tiptap h1").first().click();
  await page.keyboard.type("X");
  await page.keyboard.press("Enter");
  await page.keyboard.type("typed");
  await expect(page.locator(".tiptap h1").first()).toHaveText("Binned");
  await expect(editor).not.toContainText("typed");
  expect((await editorSeen(page)).editable).toBeUndefined();
});

test("a document reopened at launch takes keystrokes at once, library or not (#480)", async () => {
  current = await launch();
  const first = await firstPage(current.app);
  await first.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(first).click();
  await first.keyboard.type("Kept");
  await expect(tree(first).getByRole("treeitem", { name: /Kept/ })).toBeVisible(
    { timeout: 15_000 },
  );
  const { userData } = current;
  await current.app.close();
  current = null;

  const page = await relaunchWithoutLibrary(userData);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  // Typed the moment it is editable, before any library answer.
  await titleHeading(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" again");
  await expect(titleHeading(page)).toHaveText("Kept again");
  await expect(page.getByText("is in Trash")).toHaveCount(0);
  await expect(tree(page).getByRole("treeitem")).toHaveCount(0);
  // Editable in the frame it mounted: nothing waits for the library.
  const seen = await editorSeen(page);
  if (seen.mounted === undefined || seen.editable === undefined)
    throw new Error("the editor was never seen editable");
  const delayMs = seen.editable - seen.mounted;
  test.info().annotations.push({
    type: "editable-after-mount-ms",
    description: delayMs.toFixed(1),
  });
  console.log(`[#480] editable ${delayMs.toFixed(1)} ms after mount`);
  expect(delayMs).toBeLessThan(50);
});

test("a window whose first library load failed loads it once storage answers, and Restore works (#516)", async () => {
  current = await launch();
  const first = await firstPage(current.app);
  await first.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(first).click();
  await first.keyboard.type("Kept");
  await expect(tree(first).getByRole("treeitem", { name: /Kept/ })).toBeVisible(
    { timeout: 15_000 },
  );
  await first.locator(EDITOR).first().click();
  await first.keyboard.press("ControlOrMeta+n");
  await expect(titleHeading(first)).toHaveText("", { timeout: 15_000 });
  await titleHeading(first).click();
  await first.keyboard.type("Binned");
  const row = tree(first).getByRole("treeitem", { name: /Binned/ });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.focus();
  await first.keyboard.press("Delete");
  await expect(first.getByText("is in Trash. Restore it")).toBeVisible();
  const { userData } = current;
  await current.app.close();
  current = null;

  current = await launch({
    userData,
    env: { TINYDOCY_TEST_LIBRARY_DOWN: "1" },
  });
  const page = await firstPage(current.app);
  // The first load's own retries are spent (about 3.75 s): the host is
  // told once, and before #516 the window never loaded again.
  const refused = page.waitForEvent("console", {
    predicate: (message) =>
      message.text().includes("[library] reload refused: library_unavailable"),
    timeout: 60_000,
  });
  await page.locator(".tiptap").first().waitFor({ timeout: 60_000 });
  await refused;
  await expect(
    page.getByText("This document is in Trash. Restore it to keep editing."),
  ).toBeVisible();
  await expect(tree(page).getByRole("treeitem")).toHaveCount(0);

  await current.app.evaluate(() =>
    (
      globalThis as { __tinydocyLibraryUp?: () => void }
    ).__tinydocyLibraryUp?.(),
  );
  // The next try (5 s after the failure) fills the sidebar, and the lists
  // take over from the open-time flag: the notice names the document.
  await expect(tree(page).getByRole("treeitem", { name: /Kept/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByText("“Binned” is in Trash. Restore it to keep editing."),
  ).toBeVisible();

  await files(page)
    .getByRole("button", { name: /^Trash/ })
    .click();
  await page
    .getByRole("grid")
    .getByRole("row", { name: /^Binned/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  const restored = tree(page).getByRole("treeitem", { name: /Binned/ });
  await expect(restored).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => (await stored(page)).docs.map((doc) => doc.title).sort())
    .toEqual(["Binned", "Kept"]);
  await restored.click();
  await expect(titleHeading(page)).toHaveText("Binned");
  await expect(page.getByText("is in Trash")).toHaveCount(0);
});

test("a document open in another window is focused there, not opened twice", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Shared");
  await expect(
    tree(page).getByRole("treeitem", { name: /Shared/ }),
  ).toBeVisible({ timeout: 15_000 });
  const shared = (await stored(page)).docs.find((d) => d.title === "Shared");

  // app.openWindow, what ⌥⌘-click and Quick Open's ⌥⌘↵ send.
  const opened = await page.evaluate(
    (docId) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "app.openWindow",
        { docId },
      ),
    shared?.id,
  );
  // This window holds it: main focuses this window, no second one.
  expect(opened).toEqual({ ok: true, value: { opened: true } });
  expect(
    await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    ),
  ).toBe(1);
});

const windowCount = (launched: Launched) =>
  launched.app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
  );

/** New documents, through the bridge (main → worker). */
function createDocs(page: Page, titles: string[]): Promise<string[]> {
  return page.evaluate(async (names) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const ids: string[] = [];
    for (const title of names) {
      const id = crypto.randomUUID();
      const answer = await t.invoke("index.createDoc", { id, title });
      if (!answer.ok) throw new Error(answer.error?.code);
      ids.push(id);
    }
    return ids;
  }, titles);
}

/** The document main opened a window for (`app.hello`). */
const windowDoc = (page: Page) =>
  page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge & { build: string } })
      .tinydocy;
    // A valid hello (the preload answers it from its first one anyway).
    const hello = await t.invoke("app.hello", { build: t.build });
    if (!hello.ok) throw new Error(hello.error?.code);
    return (hello.value as { docId: string | null }).docId;
  });

const openWindow = (page: Page, docId: string) =>
  page.evaluate(
    (id) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "app.openWindow",
        { docId: id },
      ),
    docId,
  );

test("Open in New Window opens the document in its own window, a few per window at most", async () => {
  // An hour-long budget window: the count below can't race the clock.
  current = await launch({ env: { TINYDOCY_RATE_WINDOW_MS: "3600000" } });
  const launched = current;
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const [elsewhere] = await createDocs(page, ["Elsewhere"]);
  await expect(
    tree(page).getByRole("treeitem", { name: /Elsewhere/ }),
  ).toBeVisible({ timeout: 15_000 });

  // From Quick Open: ⌥⌘↵ on macOS, Shift+Enter elsewhere (UX §4.1).
  // Keys go where focus is, as for a person: focus the window's document
  // first (as the other specs that type do), and type only once Quick
  // Open's field has focus. On the macOS runner neither held when keys
  // were sent at once, and the query and ⌥⌘↵ went nowhere.
  await titleHeading(page).click();
  await page.keyboard.press("ControlOrMeta+o");
  const search = page.getByRole("combobox", { name: "Quick Open" });
  await expect(search).toBeFocused();
  await page.keyboard.type("elsewhere");
  await expect(search).toHaveValue("elsewhere");
  // The query applied: "Elsewhere" alone, and selected. (A new document is
  // in the unfiltered Recent list too, so being visible proves nothing.)
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAccessibleName(/^Elsewhere/);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  const second = launched.app.waitForEvent("window");
  await page.keyboard.press(
    process.platform === "darwin" ? "Alt+Meta+Enter" : "Shift+Enter",
  );
  const other = await bridgeReady(await second);
  expect(await windowDoc(other)).toBe(elsewhere);
  await other.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  expect(await windowCount(launched)).toBe(2);
  // This window keeps its own document.
  await expect(titleHeading(page)).toHaveText("");

  // Budget: 5 new windows per window of time for each asking window
  // (one used above).
  const more = await createDocs(page, ["a", "b", "c", "d", "e"]);
  const answers = [];
  for (const id of more) answers.push(await openWindow(page, id));
  expect(answers.map((a) => (a.value as { opened: boolean }).opened)).toEqual([
    true,
    true,
    true,
    true,
    false,
  ]);
  await expect.poll(() => windowCount(launched)).toBe(6);
  // Another window still has its own budget.
  expect(await openWindow(other, more[4])).toEqual({
    ok: true,
    value: { opened: true },
  });
  await expect.poll(() => windowCount(launched)).toBe(7);
});

test("a reload gives back the documents the old page opened", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  // The page opens a document the shell never shows (as a headless rename
  // does), then reloads: a same-origin navigation main allows.
  const [held] = await createDocs(page, ["Held"]);
  const claimed = await page.evaluate(
    (docId) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("doc.open", {
        docId,
      }),
    held,
  );
  expect(claimed.ok).toBe(true);
  await page.evaluate(() => window.location.reload());
  await bridgeReady(page);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // Nothing holds it now: it opens in a window of its own, where a leaked
  // hold would only bring this window forward.
  const second = launched.app.waitForEvent("window");
  expect(await openWindow(page, held)).toEqual({
    ok: true,
    value: { opened: true },
  });
  const other = await bridgeReady(await second);
  expect(await windowDoc(other)).toBe(held);
  await other.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  expect(await windowCount(launched)).toBe(2);
});

test("renaming a document another window holds renames it there", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const [away] = await createDocs(page, ["Away"]);
  const second = launched.app.waitForEvent("window");
  expect(await openWindow(page, away)).toEqual({
    ok: true,
    value: { opened: true },
  });
  const other = await bridgeReady(await second);
  await other.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const focused = async () =>
    (await diagnostics(launched.app)).filter(
      (e) => e.event === "window_focused",
    ).length;
  const focusedBefore = await focused();

  // F2 on the row in this window's sidebar: the holder applies it.
  const row = tree(page).locator(`[role="treeitem"][data-key="doc:${away}"]`);
  await row.focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "Title" }).fill("Away renamed");
  await page.keyboard.press("Enter");
  await expect(titleHeading(other)).toHaveText("Away renamed", {
    timeout: 15_000,
  });
  await expect
    .poll(
      async () => (await stored(page)).docs.find((d) => d.id === away)?.title,
      { timeout: 15_000 },
    )
    .toBe("Away renamed");
  await expect(row).toContainText("Away renamed");
  // Nothing was brought forward, and the holder still holds it.
  expect(await focused()).toBe(focusedBefore);
  expect(await windowCount(launched)).toBe(2);
});

/** A window that shows "First", then "Second" (⌘N); returns Second's id. */
async function switchToSecond(page: Page): Promise<string> {
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("First");
  await expect(tree(page).getByRole("treeitem", { name: /First/ })).toBeVisible(
    { timeout: 15_000 },
  );
  await page.keyboard.press("ControlOrMeta+n");
  await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Second");
  await expect(
    tree(page).getByRole("treeitem", { name: /Second/ }),
  ).toBeVisible({ timeout: 15_000 });
  const id = (await stored(page)).docs.find((d) => d.title === "Second")?.id;
  if (!id) throw new Error("no Second");
  return id;
}

test("a reload reopens the document the window showed, not its first", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  const second = await switchToSecond(page);
  await page.evaluate(() => window.location.reload());
  await bridgeReady(page);
  // The new page's hello names it, and the shell opens it.
  expect(await windowDoc(page)).toBe(second);
  await expect(titleHeading(page)).toHaveText("Second", { timeout: 60_000 });
});

test("a window that moves to a list forgets its document for a reload", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  await switchToSecond(page);
  await files(page)
    .getByRole("button", { name: "Library", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.evaluate(() => window.location.reload());
  await bridgeReady(page);
  expect(await windowDoc(page)).toBeNull();
});

test("after a renderer crash the window keeps the document it showed", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  const second = await switchToSecond(page);
  // A second window to look from: the crashed page can't be driven.
  const [elsewhere] = await createDocs(page, ["Elsewhere"]);
  const opened = launched.app.waitForEvent("window");
  await openWindow(page, elsewhere);
  const other = await bridgeReady(await opened);
  await other.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // The first window (the lowest id) is the one showing Second.
  await launched.app.evaluate(({ BrowserWindow }) => {
    const [first] = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
    first?.webContents.forcefullyCrashRenderer();
  });
  await expect
    .poll(async () =>
      (await diagnostics(launched.app)).some(
        (e) => e.event === "renderer_gone",
      ),
    )
    .toBe(true);
  // Main claimed Second again for the crashed window, which reloads with
  // it: Open in New Window from the other window focuses that window, and
  // opening it here is refused.
  expect(await openWindow(other, second)).toEqual({
    ok: true,
    value: { opened: true },
  });
  expect(await windowCount(launched)).toBe(2);
  const claimed = await other.evaluate(
    (docId) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("doc.open", {
        docId,
      }),
    second,
  );
  expect(claimed).toMatchObject({ ok: false, error: { code: "already_open" } });
});

test("design shots: the status pill over a list", async () => {
  test.skip(!process.env.DESIGN_SHOTS, "DESIGN_SHOTS=<dir> takes them");
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  await setSize(launched, 1280, 820);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const ids = await createDocs(page, ["Q4 plan", "Budget 2027"]);
  await files(page)
    .getByRole("button", { name: "Library", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  const pill = page.locator('[data-status-pill="shell"]');
  const trash = async (id: string | undefined) => {
    const row = tree(page).locator(`[role="treeitem"][data-key="doc:${id}"]`);
    await row.focus();
    await page.keyboard.press("Delete");
    await expect(pill).toBeVisible();
    // Hovered, the pill stays (WCAG 1.4.13) while the shots are taken.
    await pill.hover();
  };
  const both = async (name: string) => {
    await shot(page, `${name}-light`);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await shot(page, `${name}-dark`);
    await page.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );
  };
  await trash(ids[0]);
  await both("pill-desktop");
  await setSize(launched, 390, 844);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await trash(ids[1]);
  await both("pill-390");
});
