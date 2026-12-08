/**
 * Export, import and the share sheet on phones (phones and tablets §3.5,
 * §7, PT-D7, PR M24): Send a copy from the document header's Share, with
 * `navigator.share`/`canShare` stubbed for every row (HTML shares only
 * where `canShare` says yes, after a Preparing step; Markdown shares as
 * text; a TinyDocy document and PDF never share), Export all's phone
 * copy, and folder import hidden on phones. Needs a dev server with
 * `NEXT_PUBLIC_LIBRARY=1`.
 */
import { expect, type Page, test } from "@playwright/test";

import { smallTargets } from "../helpers/touch";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const sheet = (page: Page) => page.locator('[data-slot="sheet-content"]');
const row = (page: Page, kind: string) =>
  sheet(page).locator(`[data-copy="${kind}"]`);

type Shared = { title?: string; text?: string; files?: string[] };

/**
 * A download's name as the browser saves it: Playwright's WebKit off a Mac
 * (WebKitGTK) turns spaces into underscores, where Safari keeps them.
 */
const savedName = (name: string, browserName: string) =>
  browserName === "webkit" && process.platform !== "darwin"
    ? name.replaceAll(" ", "_")
    : name;

/** Stubs the share sheet: `canShare` answers `can`; `share` records. */
async function stubShare(
  page: Page,
  { can, fail }: { can: boolean; fail?: "AbortError" | "NotAllowedError" },
): Promise<void> {
  await page.addInitScript(
    ({ can, fail }) => {
      const record = window as unknown as {
        __shared: Shared[];
        __printed: number;
      };
      record.__shared = [];
      record.__printed = 0;
      const nav = Navigator.prototype as unknown as Record<string, unknown>;
      nav.canShare = (data: ShareData) => can && Boolean(data.files);
      nav.share = async (data: ShareData) => {
        if (fail) throw new DOMException("stub", fail);
        record.__shared.push({
          title: data.title,
          text: data.text,
          files: await Promise.all(
            (data.files ?? []).map(
              async (file) => `${file.name}|${file.type}|${await file.text()}`,
            ),
          ),
        });
      };
      window.print = () => {
        record.__printed++;
      };
    },
    { can, fail },
  );
}

const shared = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shared: Shared[] }).__shared);

async function openLibrary(page: Page): Promise<void> {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
}

async function newDocument(page: Page, title: string): Promise<void> {
  const choice = page.getByRole("button", { name: "Use in Safari for now" });
  const first = page.getByRole("button", { name: "New document", exact: true });
  await expect(first).toBeVisible({ timeout: 30_000 });
  if (await choice.isVisible()) await choice.click();
  await first.click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Budget assumptions.");
  await expect(page.locator(".lwp-title bdi")).toHaveText(title);
}

async function openSendCopy(page: Page) {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(sheet(page)).toBeVisible();
  await expect(
    sheet(page).getByRole("heading", { name: "Send a copy" }),
  ).toBeVisible();
}

test.describe("Send a copy where the browser can share files", () => {
  test.use({ userAgent: ANDROID });

  test("HTML: Preparing, then Share… as a second tap", async ({
    page,
    browserName,
  }) => {
    await stubShare(page, { can: true });
    await openLibrary(page);
    await newDocument(page, "Q4 plan");
    await openSendCopy(page);
    await expect(sheet(page)).toContainText(
      "A copy won't get your later changes.",
    );
    await row(page, "html")
      .getByRole("button", { name: "Make a web page" })
      .click();
    await expect(row(page, "html")).toContainText("Q4 plan.html is ready.");
    await row(page, "html").getByRole("button", { name: "Share…" }).click();
    await expect.poll(() => shared(page)).toHaveLength(1);
    const [copy] = await shared(page);
    expect(copy.title).toBe("Q4 plan");
    const [name, type, html] = (copy.files?.[0] ?? "").split("|");
    expect(name).toBe("Q4 plan.html");
    expect(type).toBe("text/html");
    // The real browser's DOMPurify keeps the document's structure.
    expect(html).toContain("<h1");
    expect(html).toContain("Budget assumptions.</p>");
    expect(html).not.toContain("<script");

    // Markdown shares as text (`.md` isn't shareable as a file).
    await row(page, "md")
      .getByRole("button", { name: "Share as text" })
      .click();
    await expect.poll(() => shared(page)).toHaveLength(2);
    const text = (await shared(page))[1];
    expect(text.files).toEqual([]);
    expect(text.text).toContain("Budget assumptions.");

    // A TinyDocy document only downloads, and says what to do with it.
    await expect(
      row(page, "tinydoc").getByRole("button", { name: /Share/ }),
    ).toHaveCount(0);
    const download = page.waitForEvent("download");
    await row(page, "tinydoc")
      .getByRole("button", { name: "Download" })
      .click();
    expect((await download).suggestedFilename()).toBe(
      savedName("Q4 plan.tinydoc", browserName),
    );
    await expect(row(page, "tinydoc")).toContainText(
      "Downloaded. Open it on a computer with TinyDocy, or import it in My documents.",
    );

    // Every control in the sheet is at least 44 px.
    const small = await smallTargets(page, '[data-slot="sheet-content"]');
    expect(small.map((t) => `${t.name} ${t.width}×${t.height}`)).toEqual([]);

    // PDF: the OS print sheet, after the sheet has gone.
    await row(page, "pdf").getByRole("button", { name: "Print…" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __printed: number }).__printed,
        ),
      )
      .toBe(1);
  });

  test("a cancelled share is silent; a failed one offers Download", async ({
    page,
  }) => {
    await stubShare(page, { can: true, fail: "AbortError" });
    await openLibrary(page);
    await newDocument(page, "Cancelled");
    await openSendCopy(page);
    await row(page, "html")
      .getByRole("button", { name: "Make a web page" })
      .click();
    await row(page, "html").getByRole("button", { name: "Share…" }).click();
    await page.waitForTimeout(300);
    await expect(row(page, "html").getByRole("alert")).toHaveCount(0);

    await page.evaluate(() => {
      (Navigator.prototype as unknown as Record<string, unknown>).share =
        async () => {
          throw new DOMException("no", "NotAllowedError");
        };
    });
    await row(page, "html").getByRole("button", { name: "Share…" }).click();
    await expect(row(page, "html").getByRole("alert")).toHaveText(
      "Couldn't open the share sheet.",
    );
    await expect(
      row(page, "html").getByRole("button", { name: "Download" }),
    ).toBeVisible();
  });
});

test.describe("Send a copy where files can't be shared", () => {
  test.use({ userAgent: IPHONE });

  test("HTML says so and offers Download alone", async ({ page }) => {
    await stubShare(page, { can: false });
    await openLibrary(page);
    await newDocument(page, "Notes");
    await openSendCopy(page);
    await row(page, "html")
      .getByRole("button", { name: "Make a web page" })
      .click();
    await expect(row(page, "html")).toContainText(
      "This browser can't share this file. You can download it.",
    );
    await expect(
      row(page, "html").getByRole("button", { name: "Share…" }),
    ).toHaveCount(0);
    const download = page.waitForEvent("download");
    await row(page, "html").getByRole("button", { name: "Download" }).click();
    expect((await download).suggestedFilename()).toBe("Notes.html");
  });
});

test.describe("Export all and import on phones", () => {
  test("Export all downloads and iOS says where it went", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      userAgent: IPHONE,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: "block",
      acceptDownloads: true,
    });
    const page = await context.newPage();
    // Phones have no save picker (desktop Chromium's emulation does).
    await page.addInitScript(() => {
      delete (window as unknown as { showSaveFilePicker?: unknown })
        .showSaveFilePicker;
    });
    await openLibrary(page);
    await newDocument(page, "Backup me");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page
      .getByRole("button", { name: /^Stored in this browser/ })
      .first()
      .click();
    const download = page.waitForEvent("download");
    await sheet(page).getByRole("button", { name: "Export all…" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);
    await expect(page.locator(".lw-export-pill")).toContainText(
      "Backup downloaded. On iPhone, find it in Files › Downloads.",
    );
    await context.close();
  });

  test("folder import is hidden on phones", async ({ browser }) => {
    const context = await browser.newContext({
      userAgent: ANDROID,
      viewport: { width: 412, height: 839 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    await openLibrary(page);
    await page
      .getByRole("button", { name: "Import…", exact: true })
      .click({ timeout: 30_000 });
    const dialog = page.getByRole("dialog", { name: "Import" });
    await expect(
      dialog.getByRole("button", { name: "Choose files…" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Choose a folder…" }),
    ).toHaveCount(0);
    await expect(dialog).toContainText(
      "To import a folder, use a computer, or import a TinyDocy backup zip.",
    );
    await context.close();
  });
});

test.describe("Send a copy and the Back gesture", () => {
  test.use({ userAgent: ANDROID });

  test("Back closes the sheet, and it never comes back", async ({ page }) => {
    await stubShare(page, { can: true });
    await openLibrary(page);
    await newDocument(page, "Leaving");
    await openSendCopy(page);
    // Android's Back gesture: a popstate under the open sheet.
    await page.evaluate(() => history.back());
    await expect(page.locator(".lwp-home")).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    // Forward to the same document: still closed.
    await page.evaluate(() => history.forward());
    await expect(page.locator(".lwp-title bdi")).toHaveText("Leaving");
    await expect(sheet(page)).toHaveCount(0);
    // Another document: closed too.
    await page.evaluate(() => history.back());
    await page.locator(".lwp-fab").click();
    await expect(editor(page)).toBeVisible({ timeout: 30_000 });
    await expect(sheet(page)).toHaveCount(0);
  });
});

test.describe("Copy as Markdown without a clipboard", () => {
  test.use({ userAgent: ANDROID });

  test("says so and points at Share as text or Download", async ({ page }) => {
    await stubShare(page, { can: true });
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "clipboard", {
        configurable: true,
        get: () => undefined,
      });
    });
    await openLibrary(page);
    await newDocument(page, "No clipboard");
    await openSendCopy(page);
    await row(page, "md")
      .getByRole("button", { name: "Copy as Markdown" })
      .click();
    await expect(row(page, "md").getByRole("alert")).toHaveText(
      "This browser won't let TinyDocy copy. Use Share as text or Download instead.",
    );
  });
});

test.describe("Print on a phone", () => {
  test.use({ userAgent: ANDROID });

  test("prints the document across pages, without the app around it", async ({
    page,
    browserName,
  }) => {
    // It types a long document, and Linux WebKit slows several-fold while
    // parallel workers share the runner's CPU.
    test.slow();
    await stubShare(page, { can: true });
    await openLibrary(page);
    await newDocument(page, "Long");
    // Short lines in one type call ("\n" presses Enter): while the nightly's
    // other workers load its runner, Linux WebKit types at 21–25 ms a key,
    // and 45 long lines (about 1,200 keys) then ran past 30 s. Each
    // line is still a paragraph, and 45 of them still run past one screen.
    const lines = Array.from({ length: 45 }, (_, i) => `\nLine ${i + 1}.`);
    await page.keyboard.type(lines.join(""));
    await expect(editor(page)).toContainText("Line 45.");
    await page.emulateMedia({ media: "print" });
    // No header, phone bar, sidebar or pill: the document only.
    await expect(page.locator(".lwp-bar")).toBeHidden();
    await expect(page.locator("[data-mobile-bar]")).toBeHidden();
    await expect(editor(page)).toBeVisible();
    const flow = await page.evaluate(() => ({
      doc: document
        .querySelector(".lw-doc .ProseMirror")
        ?.getBoundingClientRect().height,
      page: document.scrollingElement?.scrollHeight ?? 0,
      screen: window.innerHeight,
    }));
    // The text runs past one screen in the page itself, not in a clipped
    // scroller.
    expect(flow.doc ?? 0).toBeGreaterThan(flow.screen);
    expect(flow.page).toBeGreaterThan(flow.screen);
    if (browserName === "chromium") {
      const pdf = (await page.pdf({ format: "A6" })).toString("latin1");
      const pages = pdf.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
      expect(pages).toBeGreaterThan(1);
    }
    await page.emulateMedia({ media: null });
  });
});
