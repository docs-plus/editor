/**
 * "Copy to My documents" (web library §5.2, §10 "Copy from the sandbox",
 * W9). Needs `NEXT_PUBLIC_LIBRARY=1`. With `NEXT_PUBLIC_LIBRARY_ORIGIN`
 * set to another host of the same server (for example
 * `http://127.0.0.1:<port>` beside `http://localhost:<port>`, with
 * `NEXT_PUBLIC_SITE_URL` the sandbox's) the two sides are different
 * origins, as under W-D8; without it they share one, as CI runs it.
 */
import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

const QUESTION = /^Add “.*” to My documents\?$/;

async function sandboxWithText(page: Page, text: string): Promise<void> {
  await new EditorPage(page).goto();
  await new EditorPage(page).waitForSync();
  const body = page.locator(".tiptap").first();
  await body.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(text);
}

test.describe("Copy to My documents", () => {
  test("copies the open sandbox document as a private copy, after consent", async ({
    page,
    context,
  }) => {
    const marker = `Copied ${Date.now()}`;
    await sandboxWithText(page, marker);
    await page.getByTestId("public-chip").click();
    const popup = context.waitForEvent("page");
    await page.getByRole("button", { name: "Copy to My documents" }).click();
    const library = await popup;
    await library.waitForLoadState();
    expect(new URL(library.url()).pathname).toBe("/library");

    const dialog = library.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: QUESTION })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      dialog.getByText("Later changes in the sandbox won’t reach it."),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Add" }).click();
    await expect(dialog).toBeHidden();

    // The pill's Open, not a list row's.
    await library
      .locator("[data-status-pill]")
      .getByRole("button", { name: "Open" })
      .click();
    await expect(library.locator(".lw-doc .ProseMirror")).toContainText(
      marker,
      { timeout: 30_000 },
    );
    // The opener link is cut once the copy arrived.
    expect(await library.evaluate(() => window.opener)).toBeNull();
  });

  test("Cancel stores nothing", async ({ page, context }) => {
    await sandboxWithText(page, "Not kept");
    await page.getByTestId("public-chip").click();
    const popup = context.waitForEvent("page");
    await page.getByRole("button", { name: "Copy to My documents" }).click();
    const library = await popup;
    const dialog = library.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      library.getByText("Documents you create here are saved", {
        exact: false,
      }),
    ).toBeVisible();
  });

  test("ignores a copy sent from any other origin", async ({
    page,
    context,
    baseURL,
  }) => {
    const libraryUrl = new URL("/library", baseURL).toString();
    // A page on an origin that is neither the sandbox's nor the library's.
    await page.route("http://evil.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>
          const target = window.open(${JSON.stringify(libraryUrl)}, "tinydocy-receive");
          setInterval(() => {
            const bytes = new TextEncoder().encode("TINYDOC2 not really");
            try { target.postMessage({ kind: "tinydoc", bytes, title: "Injected" }, "*"); } catch {}
          }, 200);
        </script>`,
      }),
    );
    const popup = context.waitForEvent("page");
    await page.goto("http://evil.test/");
    const library = await popup;
    await library.waitForLoadState();
    await expect(
      library.getByText("Documents you create here are saved", {
        exact: false,
      }),
    ).toBeVisible({ timeout: 30_000 });
    await library.waitForTimeout(1500);
    await expect(library.getByRole("dialog")).toHaveCount(0);
    await expect(library.getByText("Injected")).toHaveCount(0);
  });

  test("the sandbox never cuts its opener link with a COOP header", async ({
    request,
  }) => {
    for (const path of ["/", "/library"]) {
      const coop =
        (await request.get(path)).headers()["cross-origin-opener-policy"] ?? "";
      expect(["", "same-origin-allow-popups", "unsafe-none"]).toContain(coop);
    }
  });
});
