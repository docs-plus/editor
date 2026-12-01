/**
 * Several tabs on one library document (web library §4, §10 "Multiple
 * tabs" and "No Web Locks", W3), on the library harness's `/lease` page:
 * the real `IdbDocStore`, Web Locks and BroadcastChannel in Chromium. Two
 * pages in one context are two tabs of one browser profile.
 *
 * Run: `bun tests/harness/library/serve.ts`, then
 * `CI= bun playwright test --project=library library-lease`.
 */
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { LEASE_COPY } from "@/components/library/lease-copy";

/** A fresh document id per test, so tests never share a lock or rows. */
function docUrl(testInfo: { testId: string }): string {
  return `/lease?doc=${encodeURIComponent(testInfo.testId)}`;
}

async function openTab(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.__lease?.role() !== "pending");
  return page;
}

const role = (page: Page) => page.evaluate(() => window.__lease?.role());
const text = (page: Page) => page.evaluate(() => window.__lease?.text());

async function typeAtEnd(page: Page, value: string): Promise<void> {
  const area = page.getByTestId("doc");
  await area.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+End");
  await page.keyboard.type(value);
}

test.describe("library: several tabs on one document", () => {
  test("the second tab mirrors live and read-only, then Edit here hands over", async ({
    context,
  }, testInfo) => {
    const url = docUrl(testInfo);
    const writer = await openTab(context, url);
    expect(await role(writer)).toBe("writer");
    await typeAtEnd(writer, "From A.");

    const mirror = await openTab(context, url);
    expect(await role(mirror)).toBe("mirror");
    await expect(mirror.getByText(LEASE_COPY.openElsewhere)).toBeVisible();
    await expect(mirror.getByTestId("doc")).toHaveAttribute(
      "aria-readonly",
      "true",
    );
    await expect(mirror.getByTestId("doc")).toHaveValue("From A.");

    await typeAtEnd(writer, " Live.");
    await expect(mirror.getByTestId("doc")).toHaveValue("From A. Live.");

    await mirror
      .getByRole("button", { name: "Edit here", exact: true })
      .click();
    await expect.poll(() => role(mirror)).toBe("writer");
    await expect(mirror.getByTestId("doc")).toBeFocused();
    await expect(mirror.getByTestId("doc")).toHaveAttribute(
      "aria-readonly",
      "false",
    );
    await expect(writer.getByText(LEASE_COPY.openElsewhere)).toBeVisible();

    await typeAtEnd(mirror, " From B.");
    await expect(writer.getByTestId("doc")).toHaveValue(
      "From A. Live. From B.",
    );
    await mirror.evaluate(() => window.__lease?.flush());
    expect(await mirror.evaluate(() => window.__lease?.stored())).toBe(
      "From A. Live. From B.",
    );
  });

  test("closing the writer promotes the mirror and rescues unsaved edits", async ({
    context,
  }, testInfo) => {
    const url = docUrl(testInfo);
    const writer = await openTab(context, url);
    await typeAtEnd(writer, "Saved.");
    await writer.evaluate(() => window.__lease?.flush());
    const mirror = await openTab(context, url);

    await writer.evaluate(() => window.__lease?.blockWrites());
    await typeAtEnd(writer, " Unsaved.");
    await expect(mirror.getByTestId("doc")).toHaveValue("Saved. Unsaved.");
    expect(await mirror.evaluate(() => window.__lease?.stored())).toBe(
      "Saved.",
    );

    await writer.close({ runBeforeUnload: false });
    await expect.poll(() => role(mirror)).toBe("writer");
    await mirror.evaluate(() => window.__lease?.flush());
    expect(await mirror.evaluate(() => window.__lease?.stored())).toBe(
      "Saved. Unsaved.",
    );

    // A reload reads it back from storage.
    await mirror.reload();
    await mirror.waitForFunction(() => window.__lease?.role() === "writer");
    expect(await text(mirror)).toBe("Saved. Unsaved.");
  });

  test("an unresponsive writer: Edit here anyway steals and nothing is lost", async ({
    context,
  }, testInfo) => {
    const url = docUrl(testInfo);
    const writer = await openTab(context, url);
    await writer.evaluate(() => window.__lease?.ignoreHandoff(true));
    await writer.evaluate(() => window.__lease?.blockWrites());
    await typeAtEnd(writer, "Queued in A.");

    const mirror = await openTab(context, url);
    await expect(mirror.getByTestId("doc")).toHaveValue("Queued in A.");
    await mirror
      .getByRole("button", { name: "Edit here", exact: true })
      .click();
    await expect(mirror.getByText(LEASE_COPY.unanswered)).toBeVisible({
      timeout: 6000,
    });
    await mirror.getByRole("button", { name: "Edit here anyway" }).click();
    await expect.poll(() => role(mirror)).toBe("writer");
    await expect(writer.getByText(LEASE_COPY.moved)).toBeVisible();
    await expect(writer.getByTestId("doc")).toHaveAttribute(
      "aria-readonly",
      "true",
    );

    await mirror.evaluate(() => window.__lease?.flush());
    expect(await mirror.evaluate(() => window.__lease?.stored())).toBe(
      "Queued in A.",
    );
  });

  test("a duplicated tab opens as a mirror", async ({ context }, testInfo) => {
    const url = docUrl(testInfo);
    const first = await openTab(context, url);
    await typeAtEnd(first, "Original.");
    const duplicate = await openTab(context, url);
    expect(await role(duplicate)).toBe("mirror");
    await expect(duplicate.getByTestId("doc")).toHaveValue("Original.");
  });

  test("leaving the page releases the lock, and coming back takes it again", async ({
    context,
  }, testInfo) => {
    const url = docUrl(testInfo);
    const page = await openTab(context, url);
    await typeAtEnd(page, "Before.");
    await page.evaluate(() => window.__lease?.flush());

    await page.goto("/");
    // Released in pagehide: another tab can take it at once.
    const other = await openTab(context, url);
    expect(await role(other)).toBe("writer");
    await other.close();

    await page.goBack();
    await page.waitForFunction(() => window.__lease?.role() === "writer");
    expect(await text(page)).toBe("Before.");
  });

  test("a bfcache round trip releases the lock and takes it back", async ({
    context,
  }, testInfo) => {
    // Playwright's Chromium runs with bfcache off, so the page transition
    // events a bfcache round trip fires are dispatched by hand.
    const url = docUrl(testInfo);
    const page = await openTab(context, url);
    await typeAtEnd(page, "Kept.");
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    expect(await role(page)).toBe("mirror");

    const other = await openTab(context, url);
    expect(await role(other)).toBe("writer");
    await typeAtEnd(other, " Meanwhile.");
    await other.close();

    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page.waitForFunction(() => window.__lease?.role() === "writer");
    await expect(page.getByTestId("doc")).toHaveValue("Kept. Meanwhile.");
    await page.evaluate(() => window.__lease?.flush());
    expect(await page.evaluate(() => window.__lease?.stored())).toBe(
      "Kept. Meanwhile.",
    );
  });
});

test.describe("library: no Web Locks", () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      // Lockdown Mode, or Safari before 15.4.
      delete (Navigator.prototype as { locks?: unknown }).locks;
    });
  });

  test("both tabs edit, both sets of edits survive a reload, and the banner shows", async ({
    context,
  }, testInfo) => {
    const url = docUrl(testInfo);
    const a = await openTab(context, url);
    const b = await openTab(context, url);
    expect(await role(a)).toBe("solo");
    expect(await role(b)).toBe("solo");
    await expect(a.getByText(LEASE_COPY.noLocks)).toBeVisible();

    await typeAtEnd(a, "A.");
    await typeAtEnd(b, "B.");
    await a.evaluate(() => window.__lease?.flush());
    await b.evaluate(() => window.__lease?.flush());

    await a.reload();
    await a.waitForFunction(() => window.__lease?.role() === "solo");
    const saved = await text(a);
    expect(saved).toContain("A.");
    expect(saved).toContain("B.");

    await a.getByRole("button", { name: "OK" }).click();
    await expect(a.getByText(LEASE_COPY.noLocks)).toBeHidden();
  });
});
