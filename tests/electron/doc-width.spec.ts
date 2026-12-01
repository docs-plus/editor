/**
 * Per-document page width on desktop (P2.9c-2; preferences design §4.3
 * "Width semantics", §5.8, §5.15 test 7): the Page popover's THIS
 * DOCUMENT sets this document's width in `doc_view` (through
 * `view.setWidth`), read before the editor mounts, so it survives a
 * relaunch; another document keeps the default; "Use for all documents"
 * moves it to the default and "Reset" drops it.
 *
 * `PAGE_UI_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */
import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const SHOTS = process.env.PAGE_UI_SHOTS_DIR;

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

async function openDocument(launched: Launched, width = 1280): Promise<Page> {
  const page = await firstPage(launched.app);
  await launched.app.evaluate(({ BrowserWindow }, w) => {
    BrowserWindow.getAllWindows()[0].setContentSize(w, 820);
  }, width);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

/** ⋯ › Page…: the Page popover beside ⋯. */
async function openPagePopover(page: Page) {
  await page
    .locator('[data-toolbar-group="more"] [aria-haspopup="menu"]')
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Page…" }).click();
  const dialog = page.getByRole("dialog", { name: "Page" });
  await expect(dialog).toBeVisible();
  return dialog;
}

const frame = (page: Page) => page.locator(".page-frame").first();
const shownDoc = (page: Page) =>
  page.locator("[data-document-id]").first().getAttribute("data-document-id");

const stored = (page: Page, docId: string | null) =>
  page.evaluate(
    (id) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("view.get", {
        docId: id,
      }),
    docId,
  );

test("THIS DOCUMENT sets this document's width; it survives a relaunch", async () => {
  current = await launch();
  const page = await openDocument(current);
  const docId = await shownDoc(page);
  const dialog = await openPagePopover(page);

  const section = dialog.getByRole("region", { name: "This document" });
  await expect(section).toBeVisible();
  // On a library host the app-wide section has no Width of its own.
  await expect(dialog.getByRole("radiogroup", { name: "Width" })).toHaveCount(
    1,
  );
  await expect(
    dialog.getByText("For all documents on this computer."),
  ).toBeVisible();

  await section.getByRole("radio", { name: "Wide" }).click();
  await expect(frame(page)).toHaveAttribute("data-doc-width", "wide");
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-page-width",
    "wide",
  );
  await expect(section.getByText("Wider than your default.")).toBeVisible();
  await expect(
    section.getByRole("button", { name: "Use for all documents" }),
  ).toBeVisible();
  await expect
    .poll(() => stored(page, docId))
    .toEqual({ ok: true, value: { width: "wide" } });
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/this-document-light-1280.png` });
    await page.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("prefs.set", {
        appearance: "dark",
      }),
    );
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.screenshot({ path: `${SHOTS}/this-document-dark-1280.png` });
    await page.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("prefs.set", {
        appearance: "light",
      }),
    );
  }

  const { userData } = current;
  await current.app.close();
  current = await launch({ userData });
  const again = await openDocument(current);
  expect(await shownDoc(again)).toBe(docId);
  await expect(frame(again)).toHaveAttribute("data-doc-width", "wide");
});

test("another document keeps the default; Use for all and Reset", async () => {
  current = await launch();
  const page = await openDocument(current);
  const first = await shownDoc(page);
  let dialog = await openPagePopover(page);
  let section = dialog.getByRole("region", { name: "This document" });
  await section.getByRole("radio", { name: "Narrow" }).click();
  await expect(frame(page)).toHaveAttribute("data-doc-width", "narrow");
  await expect(section.getByText("Narrower than your default.")).toBeVisible();

  // Reset: this document follows the default again, and the row goes.
  await section.getByRole("button", { name: "Reset" }).click();
  await expect(frame(page)).not.toHaveAttribute("data-doc-width", /.+/);
  await expect
    .poll(() => stored(page, first))
    .toEqual({ ok: true, value: { width: null } });

  await section.getByRole("radio", { name: "Full" }).click();
  await expect(
    section.getByText("Full width for this document."),
  ).toBeVisible();
  await section.getByRole("button", { name: "Use for all documents" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-page-width", "full");
  await expect(frame(page)).not.toHaveAttribute("data-doc-width", /.+/);
  await expect
    .poll(() => stored(page, first))
    .toEqual({ ok: true, value: { width: null } });
  await page.keyboard.press("Escape");

  // A second document: Narrow of its own; the first keeps the default.
  const second = await page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const id = crypto.randomUUID();
    const answer = await t.invoke("index.createDoc", { id, title: "Second" });
    if (!answer.ok) throw new Error(answer.error?.code);
    return id;
  });
  await page
    .getByRole("tree")
    .getByRole("treeitem", { name: /Second/ })
    .click();
  await expect.poll(() => shownDoc(page)).toBe(second);
  await page.locator(EDITOR).first().waitFor();
  dialog = await openPagePopover(page);
  section = dialog.getByRole("region", { name: "This document" });
  await expect(section.getByRole("radio", { name: "Full" })).toBeChecked();
  await section.getByRole("radio", { name: "Narrow" }).click();
  await expect(frame(page)).toHaveAttribute("data-doc-width", "narrow");
  await expect
    .poll(() => stored(page, first))
    .toEqual({ ok: true, value: { width: null } });
});

test("a window that doesn't hold a document can't set its width", async () => {
  current = await launch();
  const page = await openDocument(current);
  const answer = await page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const id = crypto.randomUUID();
    await t.invoke("index.createDoc", { id, title: "Elsewhere" });
    return t.invoke("view.setWidth", { docId: id, width: "wide" });
  });
  expect(answer).toMatchObject({ ok: false, error: { code: "forbidden" } });
});
