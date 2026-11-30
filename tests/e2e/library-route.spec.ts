/**
 * My documents on `/library` (web library §5, §7.3, §10 "Fresh storage",
 * W4): needs a dev server with `NEXT_PUBLIC_LIBRARY=1` (CI's `make dev`
 * sets it). Every test starts with empty storage (a new context).
 */
import { expect, type Page, type Request, test } from "@playwright/test";

const HOCUS = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";

async function openLibrary(page: Page): Promise<void> {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("button", { name: "New document" }).first(),
  ).toBeVisible({ timeout: 30_000 });
}

async function newDocument(page: Page, title: string, body: string) {
  await page.getByRole("button", { name: "New document" }).first().click();
  const editor = page.locator(".lw-doc .ProseMirror");
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const heading = editor.locator("h1").first();
  await heading.click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type(body);
}

test.describe("library route", () => {
  test("first run: the copy, no socket, no analytics, never indexed", async ({
    page,
  }) => {
    const sockets: string[] = [];
    const thirdParty: string[] = [];
    page.on("websocket", (socket) => sockets.push(socket.url()));
    page.on("request", (request: Request) => {
      const url = new URL(request.url());
      if (!["localhost", "127.0.0.1"].includes(url.hostname))
        thirdParty.push(request.url());
    });
    await openLibrary(page);
    await expect(
      page.getByText(
        "Documents you create here are saved in this browser on this device.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "My documents" }),
    ).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    await expect(page.getByLabel("Analytics consent")).toHaveCount(0);

    await newDocument(page, "Private", "Nothing leaves this browser.");
    await page.waitForTimeout(500);
    // Only the dev server's own hot-reload socket; never Hocuspocus.
    expect(sockets.filter((url) => !url.includes("/_next/"))).toEqual([]);
    expect(sockets.some((url) => url.startsWith(HOCUS))).toBe(false);
    expect(thirdParty).toEqual([]);
  });

  test("sends its own CSP and no referrer; the sandbox keeps its own", async ({
    request,
  }) => {
    const library = await request.get("/library");
    const policy = library.headers()["content-security-policy"] ?? "";
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/twitter|twimg|googletagmanager|x\.com/);
    const connect = policy.match(/connect-src ([^;]*)/)?.[1] ?? "";
    expect(connect).not.toContain(HOCUS.replace(/^ws:\/\//, ""));
    expect(library.headers()["referrer-policy"]).toBe("no-referrer");

    const sandbox = await request.get("/");
    const sandboxPolicy = sandbox.headers()["content-security-policy"] ?? "";
    expect(sandboxPolicy).toContain("https://platform.twitter.com");
    expect(sandbox.headers()["referrer-policy"]).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  test("a document survives a reload, and its id never reaches the URL", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Q4 plan", "Goals for the quarter.");
    await expect(
      page.locator(".lw-item", { hasText: "Q4 plan" }),
    ).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/library");
    expect(page.url()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);

    await page.reload();
    const editor = page.locator(".lw-doc .ProseMirror");
    await expect(editor).toContainText("Goals for the quarter.", {
      timeout: 30_000,
    });
    await expect(editor.locator("h1").first()).toHaveText("Q4 plan");
  });

  test("Back and Forward move between opened documents", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "First", "One.");
    await expect(page.locator(".lw-item", { hasText: "First" })).toBeVisible();
    await newDocument(page, "Second", "Two.");
    await expect(page.locator(".lw-item", { hasText: "Second" })).toBeVisible();

    const editor = page.locator(".lw-doc .ProseMirror");
    await page.goBack();
    await expect(editor.locator("h1").first()).toHaveText("First");
    await page.goForward();
    await expect(editor.locator("h1").first()).toHaveText("Second");
  });

  test("an unknown document in history says it isn't in this browser", async ({
    page,
  }) => {
    await openLibrary(page);
    await page.evaluate(() =>
      history.replaceState(
        { ...history.state, doc: "00000000-0000-4000-8000-000000000000" },
        "",
      ),
    );
    await page.reload();
    await expect(
      page.getByText("This document isn’t in this browser."),
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Go to My documents" }).click();
    await expect(
      page.getByText("Documents you create here are saved", { exact: false }),
    ).toBeVisible();
  });

  test("a second tab on the same document is a read-only mirror", async ({
    page,
    context,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Shared", "Typed in the first tab.");
    await expect(page.locator(".lw-item", { hasText: "Shared" })).toBeVisible();

    const second = await context.newPage();
    await openLibrary(second);
    await second.locator(".lw-item", { hasText: "Shared" }).click();
    await expect(
      second.getByText("This document is open for editing in another tab.", {
        exact: false,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const mirror = second.locator(".lw-doc .ProseMirror");
    await expect(mirror).toHaveAttribute("contenteditable", "false");

    await page.locator(".lw-doc .ProseMirror").press("End");
    await page.keyboard.type(" Live.");
    await expect(mirror).toContainText("Typed in the first tab. Live.");

    await second
      .getByRole("button", { name: "Edit here", exact: true })
      .click();
    await expect(mirror).toHaveAttribute("contenteditable", "true");
    await expect(
      page.getByText("This document is open for editing in another tab.", {
        exact: false,
      }),
    ).toBeVisible();
  });
});
