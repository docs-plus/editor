/**
 * Settings › Page: "N documents have their own width. [Reset them]"
 * (preferences design §4.3, §4.6, §5.8): the line counts the documents
 * that keep a width of their own; Reset them clears every one, the open
 * document follows the default at once (`view.widthsChanged`), and the
 * pill's Undo puts them back. A document window may not call the reset.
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

async function documentWindow(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

async function openSettingsPage(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await launched.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  await page.getByRole("tab", { name: "Page" }).click();
  return page;
}

const invoke = (page: Page, channel: string, args: unknown) =>
  page.evaluate(
    ([c, a]) =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(c, a),
    [channel, args] as const,
  );

test("Reset them clears every document's width, the open one at once; Undo puts them back", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const shown = await doc
    .locator("[data-document-id]")
    .first()
    .getAttribute("data-document-id");
  expect(
    await invoke(doc, "view.setWidth", { docId: shown, width: "wide" }),
  ).toEqual({ ok: true, value: null });
  // Set behind the page's back, so the frame shows it only once the page
  // reads it again (Undo's `view.widthsChanged` below).
  const frame = doc.locator(".page-frame").first();

  // A document window may not reset everyone's widths.
  expect(await invoke(doc, "view.resetWidths", {})).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });

  const settings = await openSettingsPage(launched);
  await expect(
    settings.getByText("1 document has its own width."),
  ).toBeVisible();
  if (SHOTS) {
    await settings.screenshot({ path: `${SHOTS}/settings-page-light.png` });
    await invoke(settings, "prefs.set", { appearance: "dark" });
    await expect(settings.locator("html")).toHaveClass(/\bdark\b/);
    await settings.screenshot({ path: `${SHOTS}/settings-page-dark.png` });
    await invoke(settings, "prefs.set", { appearance: "light" });
  }

  await settings.getByRole("button", { name: "Reset them" }).click();
  await expect(
    settings
      .getByRole("status")
      .filter({ hasText: "1 document now uses your default width." }),
  ).toHaveCount(1);
  await expect(settings.getByText("has its own width.")).toHaveCount(0);
  await expect(frame).not.toHaveAttribute("data-doc-width", /.+/);
  expect(await invoke(doc, "view.get", { docId: shown })).toEqual({
    ok: true,
    value: { width: null },
  });

  await settings.getByRole("button", { name: "Undo" }).click();
  await expect(
    settings.getByText("1 document has its own width."),
  ).toBeVisible();
  // Main told the document window: it reads its width again.
  await expect(frame).toHaveAttribute("data-doc-width", "wide");
});
