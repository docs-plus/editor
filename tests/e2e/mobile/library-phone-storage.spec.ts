/**
 * Storage and install on phones (phones and tablets §3.2, §3.3, §7, PR
 * M23): the iOS first-run choice card and the install steps, the iPhone
 * storage card in a Safari tab and in the Home Screen app, Android's
 * Install row and `persist()` after `appinstalled`, the in-app browser
 * banner and Can't save on a phone. Each test sets the user agent it
 * needs, so both `mobile` and `mobile-webkit` run every state. Needs a dev
 * server with `NEXT_PUBLIC_LIBRARY=1`.
 */
import { expect, type Page, test } from "@playwright/test";

import { smallTargets } from "../helpers/touch";

/** No control under 44 px inside `scope` (§5.3). */
async function auditTargets(page: Page, scope: string): Promise<void> {
  const small = await smallTargets(page, scope);
  expect(small.map((t) => `${t.name} ${t.width}×${t.height}`)).toEqual([]);
}

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const INSTAGRAM = `${IPHONE} Instagram 350.0.0.0.0 (iPhone15,2; iOS 26_0)`;

const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const sheet = (page: Page) => page.locator('[data-slot="sheet-content"]');
const choice = (page: Page) => page.locator('[data-problem="ios_first_run"]');

async function openLibrary(page: Page): Promise<void> {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
}

async function newDocument(page: Page, title: string): Promise<void> {
  const firstRun = page.getByRole("button", {
    name: "New document",
    exact: true,
  });
  const fab = page.locator(".lwp-fab");
  await expect(firstRun.or(fab)).toBeVisible({ timeout: 30_000 });
  await ((await fab.isVisible()) ? fab : firstRun).click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Body");
  await expect(page.locator(".lwp-title bdi")).toHaveText(title);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".lwp-home")).toBeVisible();
}

async function openStorage(page: Page) {
  await page
    .getByRole("button", { name: /^Stored in this browser/ })
    .first()
    .click();
  await expect(sheet(page)).toBeVisible();
  return sheet(page);
}

/** The Home Screen app: `display-mode: standalone` matches. */
async function standalone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes("display-mode: standalone")
        ? ({
            ...real(query),
            matches: true,
            media: query,
          } as MediaQueryList)
        : real(query);
  });
}

test.describe("iPhone in a Safari tab", () => {
  test.use({ userAgent: IPHONE });

  test("the first run offers install first, once (§3.2)", async ({ page }) => {
    await openLibrary(page);
    await expect(choice(page)).toContainText(
      "Keep your documents safe on this iPhone",
    );
    await expect(choice(page)).toContainText(
      "Do this first: the Home Screen app starts with its own empty library.",
    );
    await auditTargets(page, '[data-problem="ios_first_run"]');
    // [How to add…]: three steps with Safari's Share icon, then Done.
    await choice(page)
      .getByRole("button", { name: "How to add to Home Screen" })
      .click();
    await expect(sheet(page)).toContainText("Tap Add to Home Screen.");
    await expect(sheet(page)).toContainText("Keep Open as Web App on");
    await expect(sheet(page)).toContainText(
      "Then open My documents from your Home Screen.",
    );
    // An empty library has nothing to export first.
    await expect(sheet(page).getByRole("note")).toHaveCount(0);
    await auditTargets(page, '[data-slot="sheet-content"]');
    await sheet(page).getByRole("button", { name: "Done" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(choice(page)).toBeVisible();

    // [Use in Safari for now] closes it for good.
    await choice(page)
      .getByRole("button", { name: "Use in Safari for now" })
      .click();
    await expect(choice(page)).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "New document", exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(choice(page)).toHaveCount(0);
  });

  test("the card names Safari and the iPhone; install says export first", async ({
    page,
  }) => {
    await openLibrary(page);
    await choice(page)
      .getByRole("button", { name: "Use in Safari for now" })
      .click();
    await newDocument(page, "Kept");
    const card = await openStorage(page);
    await expect(card).toContainText(
      "Stored only in Safari on this iPhone. Safari deletes it if you don't open My documents for 7 days of browsing. Keep a backup, or use the Home Screen app.",
    );
    // Export all is two taps away (§3.4): ⛁, then Export all….
    await expect(
      card.getByRole("button", { name: "Export all…" }),
    ).toBeVisible();
    await card
      .getByRole("button", { name: "How to add to Home Screen" })
      .click();
    // With documents, the export line comes first.
    await expect(sheet(page).getByRole("note")).toContainText(
      "Export your documents here first, then import them in the app.",
    );
    await expect(
      sheet(page).getByRole("button", { name: "Export all…" }),
    ).toBeVisible();
  });
});

test.describe("iPhone Home Screen app", () => {
  test.use({ userAgent: IPHONE });

  test("its own empty library, and the card without the deletion line", async ({
    page,
  }) => {
    await standalone(page);
    await openLibrary(page);
    await expect(
      page.locator('[data-problem="installed_safari_empty"]'),
    ).toBeVisible({ timeout: 30_000 });
    await expect(choice(page)).toHaveCount(0);
    const card = await openStorage(page);
    await expect(card).toContainText(
      "Stored only in this app on this iPhone. Keep a backup.",
    );
    // The deletion sentence waits for M18 (v8 review).
    await expect(card).not.toContainText("Deleting the app");
    await expect(
      card.getByRole("button", { name: "How to add to Home Screen" }),
    ).toHaveCount(0);
  });
});

test.describe("Android Chrome", () => {
  test.use({ userAgent: ANDROID });

  test("Install appears with a captured prompt; persist() after install", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const record = window as unknown as { __prompted: number };
      record.__prompted = 0;
      // `persist()` says yes once the app is installed (on the prototype:
      // WebKit ignores an override on the instance).
      StorageManager.prototype.persist = () => Promise.resolve(true);
    });
    await openLibrary(page);
    // No iOS card on Android.
    await expect(
      page.getByRole("button", { name: "New document", exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(choice(page)).toHaveCount(0);
    await newDocument(page, "Notes");
    // Without a captured prompt there is no Install row.
    let card = await openStorage(page);
    await expect(card.locator('[data-problem="android_install"]')).toHaveCount(
      0,
    );
    await card.getByRole("button", { name: "Close" }).click();

    await page.evaluate(() => {
      const event = new Event("beforeinstallprompt", { cancelable: true });
      Object.assign(event, {
        prompt: async () => {
          (window as unknown as { __prompted: number }).__prompted++;
        },
        userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
      });
      window.dispatchEvent(event);
    });
    card = await openStorage(page);
    const row = card.locator('[data-problem="android_install"]');
    await expect(row).toContainText(
      "Install My documents to open it like an app. Your documents stay in this browser either way.",
    );
    await auditTargets(page, '[data-problem="android_install"]');
    await row.getByRole("button", { name: "Install" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __prompted: number }).__prompted,
        ),
      )
      .toBe(1);
    // The prompt is single-use: the row goes.
    await expect(row).toHaveCount(0);

    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(
      card.locator('[data-problem="persisted_after_install"]'),
    ).toHaveText("This browser has agreed to keep your documents.");
  });
});

test.describe("another app's browser", () => {
  test.use({ userAgent: INSTAGRAM });

  test("a banner says so and copies the link (§3.2)", async ({ page }) => {
    await page.addInitScript(() => {
      const record = window as unknown as { __copied: string[] };
      record.__copied = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (text: string) => {
            record.__copied.push(text);
            return Promise.resolve();
          },
        },
      });
    });
    await openLibrary(page);
    const banner = page.locator('[data-problem="in_app_browser"]');
    await expect(banner).toHaveText(
      /You're in another app's browser\. Documents saved here may not stay\. Open this page in Safari to keep them\./,
      { timeout: 30_000 },
    );
    // The words are the live status; its buttons aren't inside one.
    await expect(banner).not.toHaveAttribute("role", "status");
    await expect(banner.getByRole("status")).toHaveText(
      /another app's browser/,
    );
    await auditTargets(page, '[data-problem="in_app_browser"]');
    await banner.getByRole("button", { name: "Copy link" }).click();
    const copied = await page.evaluate(
      () => (window as unknown as { __copied: string[] }).__copied,
    );
    expect(copied).toHaveLength(1);
    expect(new URL(copied[0]).pathname).toBe("/library");
    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(banner).toHaveCount(0);
  });
});

test.describe("Can't save on a phone", () => {
  test.use({ userAgent: ANDROID });

  test("asks to stay in the tab (§3.3)", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Full");
    await page
      .getByRole("region", { name: "Library" })
      .getByText("Full")
      .click();
    await expect(editor(page)).toBeVisible();
    // Every write from now on fails as if storage were full.
    await page.evaluate(() => {
      const full = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
      IDBObjectStore.prototype.add = full;
      IDBObjectStore.prototype.put = full;
    });
    await editor(page).locator("p").last().click();
    await page.keyboard.type(" more");
    const banner = page.locator('[data-problem="cant_save"]');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText(
      "Stay in this tab until it says Saved. Phones can close background tabs without warning.",
    );
  });
});

test.describe("Chrome on an iPhone", () => {
  test.use({
    userAgent: IPHONE.replace(
      "Version/26.0 Mobile/15E148 Safari/604.1",
      "CriOS/140.0.0.0 Mobile/15E148 Safari/604.1",
    ),
  });

  test("names Chrome, not Safari", async ({ page }) => {
    await openLibrary(page);
    await expect(choice(page)).toContainText(
      "Chrome can delete documents stored in a tab",
    );
    await expect(choice(page)).not.toContainText("Safari");
    await choice(page)
      .getByRole("button", { name: "How to add to Home Screen" })
      .click();
    await expect(sheet(page)).toContainText("in Chrome’s toolbar.");
    await sheet(page).getByRole("button", { name: "Done" }).click();
    await choice(page)
      .getByRole("button", { name: "Use in Chrome for now" })
      .click();
    await expect(choice(page)).toHaveCount(0);
  });
});
