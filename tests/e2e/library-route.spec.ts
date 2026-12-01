/**
 * My documents on `/library` (web library §5, §7.3, §10 "Fresh storage",
 * W4–W5): needs a dev server with `NEXT_PUBLIC_LIBRARY=1` (CI's `make dev`
 * sets it). Every test starts with empty storage (a new context).
 */
import { expect, type Page, type Request, test } from "@playwright/test";

const HOCUS = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
const row = (page: Page, title: string) =>
  tree(page).getByRole("treeitem", { name: title, exact: true });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");

async function openLibrary(page: Page): Promise<void> {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
}

async function newDocument(page: Page, title: string, body: string) {
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type(body);
  // The title reaches the sidebar once the batch is saved.
  await expect(row(page, title)).toBeVisible();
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
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    await expect(page.getByLabel("Analytics consent")).toHaveCount(0);

    await page
      .getByRole("button", { name: "New document", exact: true })
      .click();
    await expect(editor(page)).toBeVisible({ timeout: 30_000 });
    await editor(page).locator("h1").first().click();
    await page.keyboard.type("Private");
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
    expect(new URL(page.url()).pathname).toBe("/library");
    expect(page.url()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);

    await page.reload();
    await expect(editor(page)).toContainText("Goals for the quarter.", {
      timeout: 30_000,
    });
    await expect(editor(page).locator("h1").first()).toHaveText("Q4 plan");
    await expect(row(page, "Q4 plan")).toBeVisible();
  });

  test("Back and Forward move between opened documents", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "First", "One.");
    await newDocument(page, "Second", "Two.");
    const title = editor(page).locator("h1").first();
    await page.goBack();
    await expect(title).toHaveText("First");
    await page.goForward();
    await expect(title).toHaveText("Second");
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

    const second = await context.newPage();
    await openLibrary(second);
    await row(second, "Shared").click();
    await expect(
      second.getByText("This document is open for editing in another tab.", {
        exact: false,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const mirror = editor(second);
    await expect(mirror).toHaveAttribute("contenteditable", "false");

    await editor(page).press("End");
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

test.describe("library UI (W5)", () => {
  test("labels the two places: My documents, the public sandbox and This browser", async ({
    page,
  }) => {
    await openLibrary(page);
    await expect(
      sidebar(page).getByText("Stored in this browser"),
    ).toBeVisible();
    const sandbox = sidebar(page).getByRole("link", { name: /Public sandbox/ });
    await expect(sandbox).toHaveAttribute("href", "/");
    await page.getByTestId("browser-chip").click();
    await expect(
      page.getByText("Stored only in this browser on this device.", {
        exact: false,
      }),
    ).toBeVisible();
  });

  test("folders and Trash persist across a reload", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Keep", "Kept.");
    await newDocument(page, "Bin", "Binned.");

    await sidebar(page)
      .getByRole("button", { name: "New Folder", exact: true })
      .click();
    const name = page.getByRole("textbox", { name: "Folder name" });
    await name.fill("Work");
    await name.press("Enter");
    await expect(row(page, "Work")).toBeVisible();

    await row(page, "Bin").focus();
    await page.keyboard.press("Delete");
    await expect(row(page, "Bin")).toHaveCount(0);
    // Stored: the trashed row is in IndexedDB before the reload.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const open = indexedDB.open("tinydocy-library");
              open.onsuccess = () => {
                const db = open.result;
                const all = db.transaction("docs").objectStore("docs").getAll();
                all.onsuccess = () => {
                  db.close();
                  resolve(
                    (all.result as { trashed_at: number | null }[]).filter(
                      (doc) => doc.trashed_at !== null,
                    ).length,
                  );
                };
              };
            }),
        ),
      )
      .toBe(1);

    await page.reload();
    await expect(row(page, "Work")).toBeVisible({ timeout: 30_000 });
    await expect(row(page, "Keep")).toBeVisible();
    await expect(row(page, "Bin")).toHaveCount(0);
    await sidebar(page).getByText("Trash", { exact: true }).click();
    await expect(
      page.locator(".lw-list").getByText("Bin", { exact: true }),
    ).toBeVisible();
  });

  test("renaming in the sidebar edits the title heading", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Draft", "Body.");
    await row(page, "Draft").focus();
    await page.keyboard.press("F2");
    const field = page.getByRole("textbox", { name: "Title" });
    await field.fill("Final");
    await field.press("Enter");
    await expect(editor(page).locator("h1").first()).toHaveText("Final");
    await expect(row(page, "Final")).toBeVisible();
    await page.reload();
    await expect(editor(page).locator("h1").first()).toHaveText("Final", {
      timeout: 30_000,
    });
  });

  test("Quick Open finds and opens a document", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Alpha notes", "A.");
    await newDocument(page, "Beta notes", "B.");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+o" : "Control+o",
    );
    const box = page.getByRole("combobox");
    await expect(box).toBeFocused();
    await box.fill("alpha");
    await page.keyboard.press("Enter");
    await expect(editor(page).locator("h1").first()).toHaveText("Alpha notes");
  });
});

test.describe("sandbox with the library on (W5)", () => {
  test("shows the Public chip and a My documents link", async ({ page }) => {
    await page.goto("/");
    const chip = page.getByTestId("public-chip");
    await expect(chip).toBeVisible({ timeout: 30_000 });
    await chip.click();
    await expect(
      page.getByText(
        "Everyone who visits tiny.docs.plus can see, edit and delete",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open My documents" }),
    ).toHaveAttribute("href", "/library");
  });
});

test.describe("library images (W11 wiring)", () => {
  test("a pasted image is stored in this browser and comes back after a reload", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Pictures", "Below:");
    // A real PNG from a canvas, pasted as the clipboard would.
    await editor(page).evaluate(async (target) => {
      const canvas = document.createElement("canvas");
      canvas.width = 40;
      canvas.height = 30;
      const context = canvas.getContext("2d");
      if (context) {
        context.fillStyle = "#3a7";
        context.fillRect(0, 0, 40, 30);
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      const data = new DataTransfer();
      if (blob)
        data.items.add(new File([blob], "green.png", { type: "image/png" }));
      target.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const image = editor(page).locator("img").first();
    await expect(image).toBeVisible({ timeout: 15_000 });
    await expect(image).toHaveAttribute("src", /^blob:/);

    const storedBlobs = () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const open = indexedDB.open("tinydocy-library");
            open.onsuccess = () => {
              const db = open.result;
              const count = db
                .transaction("blobs")
                .objectStore("blobs")
                .count();
              count.onsuccess = () => {
                db.close();
                resolve(count.result);
              };
            };
          }),
      );
    await expect.poll(storedBlobs).toBe(1);

    await page.reload();
    const again = editor(page).locator("img").first();
    await expect(again).toBeVisible({ timeout: 30_000 });
    await expect(again).toHaveAttribute("src", /^blob:/);
    // The browser decoded it from the stored bytes.
    await expect
      .poll(() =>
        again.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBe(40);
  });
});
