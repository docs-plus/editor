/**
 * P4.3: the web `/s/[id]` view against a real share server (`HOCUS_SHARES`
 * on, its own spawned Hocus). Exit criteria (plan §8.4 P4.3, test strategy
 * row): open, click, edit, and a second browser sees the edit; a link
 * preview never connects; the page never touches `global-tabs`. Needs the
 * Next.js dev server built with `NEXT_PUBLIC_SHARES=1` (CI sets it).
 */
import { execFileSync } from "node:child_process";
import { createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";

import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { HKDF_LABELS } from "@/lib/crypto/labels";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

// CSP `connect-src` pins the default collab host; this spec talks to its own.
test.use({ bypassCSP: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let hocus: SpawnedHocus;
let httpOrigin: string;
let appOrigin: string;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const hkdf = (input: Uint8Array, label: string) =>
  new Uint8Array(hkdfSync("sha256", input, new Uint8Array(0), label, 32));
const sha = (text: string) =>
  b64(createHash("sha256").update(unb64(text)).digest());

type Share = { id: string; e: string; v: string; owner: string };

/** Creates a share the way a client does (S1): secrets here, hashes to the server. */
async function createShare(): Promise<Share> {
  const e = b64(randomBytes(16));
  const owner = b64(randomBytes(16));
  const v = b64(hkdf(unb64(e), HKDF_LABELS.view));
  const authEdit = b64(hkdf(unb64(e), HKDF_LABELS.authEdit));
  const authView = b64(hkdf(unb64(v), HKDF_LABELS.authView));
  const response = await fetch(`${httpOrigin}/api/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({
      lineage: randomUUID(),
      edit_hash: sha(authEdit),
      view_hash: sha(authView),
      owner_hash: sha(owner),
      schema: 3,
    }),
  });
  expect(response.status).toBe(201);
  const { share_id: id } = (await response.json()) as { share_id: string };
  return { id, e, v, owner };
}

async function ownerCall(share: Share, method: string, suffix = "") {
  const response = await fetch(
    `${httpOrigin}/api/shares/${share.id}${suffix}`,
    {
      method,
      headers: { authorization: `Bearer ${share.owner}`, origin: appOrigin },
    },
  );
  expect(response.ok).toBe(true);
}

type Opened = {
  context: BrowserContext;
  page: Page;
  sockets: string[];
  frames: Buffer[];
  /** Every request URL, recorded from before the page loads. */
  requests: string[];
};

/** Opens a link in a fresh browser profile, watching its sockets and frames. */
async function open(
  browser: Browser,
  url: string,
  options: Parameters<Browser["newContext"]>[0] = {},
): Promise<Opened> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.addInitScript((wsUrl) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = wsUrl;
  }, hocus.url);
  const sockets: string[] = [];
  const frames: Buffer[] = [];
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("websocket", (ws) => {
    // Only the share server's: `next dev` has its own HMR socket.
    if (!ws.url().startsWith(hocus.url)) return;
    sockets.push(ws.url());
    ws.on("framesent", ({ payload }) => {
      frames.push(Buffer.from(payload));
    });
  });
  await page.goto(url);
  return { context, page, sockets, frames, requests };
}

async function continueInBrowser({ page }: Opened) {
  await page.getByRole("button", { name: "Continue in browser" }).click();
  await expect(page.locator(".tiptap")).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async ({ baseURL }) => {
  appOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  hocus = await spawnHocus({
    HOCUS_SHARES: "on",
    HOCUS_SHARE_ORIGINS: appOrigin,
    // share-admin ends a share from another process; Hocus notices it here.
    SHARE_ENDED_POLL_SECONDS: "1",
  });
  httpOrigin = hocus.url.replace(/^ws/, "http");
});

test.afterAll(async () => {
  await hocus.stop();
});

test("a link preview gets the generic card, noindex and no-referrer, and nothing about the share", async ({
  request,
}) => {
  const share = await createShare();
  // A preview fetcher runs no script and never sends the fragment.
  const response = await request.get(`/s/${share.id}`);
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["content-security-policy"]).not.toMatch(/google/);
  const html = await response.text();
  expect(html).toContain("A live document on TinyDocy");
  expect(html).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  expect(html).toMatch(/<meta name="referrer" content="no-referrer"/);
  expect(html).not.toContain(share.e);
  expect(html).not.toContain("googletagmanager");
});

test("an unknown id shape is a 404", async ({ request }) => {
  expect((await request.get("/s/not-a-share")).status()).toBe(404);
});

test("before the click nothing connects; the secret leaves the address bar and stays out after a router refresh and a reload", async ({
  browser,
}) => {
  const share = await createShare();
  const opened = await open(browser, `/s/${share.id}#e=${share.e}`);
  const { page } = opened;
  await expect(
    page.getByRole("button", { name: "Continue in browser" }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/s/${share.id}$`));
  expect(await page.evaluate(() => window.location.hash)).toBe("");
  expect(await page.title()).toBe("A live document on TinyDocy");
  // Wait as a scanner would, then check: no socket, no share request.
  await page.waitForTimeout(1500);
  expect(opened.sockets).toEqual([]);
  expect(opened.requests.filter((url) => url.startsWith(httpOrigin))).toEqual(
    [],
  );
  expect(opened.requests.some((url) => url.includes(share.e))).toBe(false);
  // Next's router keeps its own copy of the URL: a refresh must not write
  // the fragment back (it would if the strip kept the router's state).
  await page.evaluate(() =>
    (
      window as Window & { next?: { router?: { refresh(): void } } }
    ).next?.router?.refresh(),
  );
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.location.href)).not.toContain("#");
  expect(
    JSON.stringify(await page.evaluate(() => window.history.state)),
  ).not.toContain(share.e);
  // A reload never brings the secret back.
  await page.reload();
  await expect(page.getByText("use the link you were sent")).toBeVisible();
  expect(opened.sockets).toEqual([]);
  await opened.context.close();
});

test("open, click, edit: a second browser sees the edit, and neither touches global-tabs", async ({
  browser,
}) => {
  const share = await createShare();
  const link = `/s/${share.id}#e=${share.e}`;
  const first = await open(browser, link);
  await continueInBrowser(first);
  await expect(
    first.page.getByText("Anyone with the link can edit"),
  ).toBeVisible();
  const text = `Shared ${Date.now()}`;
  await first.page.locator(".tiptap").click();
  await first.page.keyboard.press("ControlOrMeta+End");
  await first.page.keyboard.press("Enter");
  await first.page.keyboard.type(text);

  const second = await open(browser, link);
  await continueInBrowser(second);
  await expect(second.page.locator(".tiptap")).toContainText(text, {
    timeout: 20_000,
  });

  for (const client of [first, second]) {
    expect(client.sockets.length).toBeGreaterThan(0);
    for (const url of client.sockets) {
      expect(url.startsWith(hocus.url)).toBe(true);
      // Tokens travel in the auth message, never in a URL.
      expect(url).not.toContain(share.e);
    }
    const sent = Buffer.concat(client.frames).toString("latin1");
    expect(sent).toContain(`share:${share.id}`);
    expect(sent).not.toContain("global-tabs");
    expect(sent).not.toContain(share.e);
  }
  await first.context.close();
  await second.context.close();
});

test("a view link opens read-only", async ({ browser }) => {
  const share = await createShare();
  const viewer = await open(browser, `/s/${share.id}#v=${share.v}`);
  await continueInBrowser(viewer);
  await expect(viewer.page.getByText("View only")).toBeVisible();
  await expect(viewer.page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await viewer.context.close();
});

test("stopping the share tells the reader, and the document stays read-only", async ({
  browser,
}) => {
  const share = await createShare();
  const reader = await open(browser, `/s/${share.id}#e=${share.e}`);
  await continueInBrowser(reader);
  await expect(reader.page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await ownerCall(share, "DELETE");
  await expect(reader.page.locator(".share-bar-status")).toContainText(
    "stopped sharing",
    { timeout: 20_000 },
  );
  await expect(reader.page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await reader.context.close();
});

test("an edit link on a share made view-only still reads, read-only", async ({
  browser,
}) => {
  const share = await createShare();
  await ownerCall(share, "POST", "/view-only");
  const reader = await open(browser, `/s/${share.id}#e=${share.e}`);
  await continueInBrowser(reader);
  await expect(reader.page.locator(".share-bar-status")).toContainText(
    "Editing was turned off",
  );
  await expect(reader.page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await reader.context.close();
});

test("below the share's schema floor the newer web can't write the marks the floor doesn't know (P4.6)", {
  tag: "@quarantine",
}, async ({ browser }) => {
  const share = await createShare();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript((wsUrl) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = wsUrl;
  }, hocus.url);
  // A server whose oldest allowed client (schema 1) knows no text colour
  // or font size.
  await page.route(`${httpOrigin}/api/info`, async (route) => {
    const response = await route.fetch();
    const info = await response.json();
    await route.fulfill({
      response,
      json: { ...info, minDesktopSchema: 1 },
    });
  });
  await page.goto(`/s/${share.id}#e=${share.e}`);
  await page.getByRole("button", { name: "Continue in browser" }).click();
  await expect(page.locator(".tiptap")).toBeVisible({ timeout: 20_000 });
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("floor check");
  await page.keyboard.press("Shift+Home");
  const increase = page.getByRole("button", { name: "Increase font size" });
  await expect(increase).toHaveAttribute("aria-disabled", "true");
  // A command straight on the editor (as a shortcut would run it).
  const wrote = await page.evaluate(() => {
    const editor = (
      window as Window & {
        __tiptap_editor?: {
          chain(): {
            setTextColor(c: string): { run(): boolean };
          };
          getHTML(): string;
        };
      }
    ).__tiptap_editor;
    editor?.chain().setTextColor("red").run();
    return editor?.getHTML() ?? "";
  });
  expect(wrote).toContain("floor check");
  expect(wrote).not.toContain("data-text-color");
  // Bold, which every client knows, still works.
  await page.locator(".tiptap").getByText("floor check").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator(".tiptap strong")).toContainText("floor check");
  await context.close();
});

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

// `DESIGN_SHOTS=<dir>`: the design review's light and dark shots at 1280 px
// and 390 px (as an iPhone in Safari), of the handoff card and the view.
test("design shots", async ({ browser }) => {
  const dir = process.env.DESIGN_SHOTS;
  test.skip(!dir, "set DESIGN_SHOTS=<dir> to take them");
  const share = await createShare();
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [1280, 390]) {
      const phone = width < 400;
      const opened = await open(browser, `/s/${share.id}#e=${share.e}`, {
        colorScheme,
        viewport: { width, height: phone ? 844 : 800 },
        ...(phone ? { userAgent: IPHONE_UA, hasTouch: true } : {}),
      });
      const { page } = opened;
      await expect(
        page.getByRole("button", { name: "Continue in browser" }),
      ).toBeVisible();
      await page.screenshot({
        path: `${dir}/handoff-${colorScheme}-${width}.png`,
      });
      await continueInBrowser(opened);
      await page.locator(".tiptap").click();
      await page.keyboard.press("ControlOrMeta+End");
      if (colorScheme === "light" && width === 1280) {
        await page.keyboard.press("Enter");
        await page.keyboard.type("Notes from the planning call");
      }
      await expect(page.locator(".share-bar")).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${dir}/view-${colorScheme}-${width}.png`,
      });
      await opened.context.close();
    }
  }
});

test("Report sends the reason to the share server, never the secret, and opens no socket", async ({
  browser,
}) => {
  const share = await createShare();
  const opened = await open(browser, `/s/${share.id}#e=${share.e}`);
  const { page } = opened;
  const posted = page.waitForRequest(
    (request) =>
      request.url() === `${httpOrigin}/api/shares/${share.id}/report` &&
      request.method() === "POST",
  );
  await page.getByRole("button", { name: "Report" }).click();
  const dialog = page.getByRole("dialog", { name: "Report this document" });
  await expect(dialog).toBeVisible();
  const send = dialog.getByRole("button", { name: "Send report" });
  await expect(send).toBeDisabled();
  await dialog
    .getByRole("radio", { name: "An image in this document" })
    .check();
  await dialog.getByLabel("Your email (optional)").fill("not an email");
  await send.click();
  await expect(dialog.getByText("Enter an email address")).toBeVisible();
  await dialog.getByLabel("Your email (optional)").fill("reader@example.test");
  await send.click();
  await expect(
    dialog.getByText("Thanks. The operator will review"),
  ).toBeVisible();
  const request = await posted;
  expect(request.postDataJSON()).toEqual({
    reason: "image",
    contact: "reader@example.test",
  });
  expect(request.headers().referer ?? "").toBe("");
  expect(
    `${JSON.stringify(request.headers())}${request.postData()}`,
  ).not.toContain(share.e);
  expect(opened.sockets).toEqual([]);
  await opened.context.close();
});

test("if the Report form's chunk can't load, the live view stays and the email link appears", async ({
  browser,
}) => {
  const share = await createShare();
  const reader = await open(browser, `/s/${share.id}#e=${share.e}`);
  await continueInBrowser(reader);
  const { page } = reader;
  // Offline, or a deploy replaced the chunks: every new script fails.
  await page.route("**/_next/static/**/*.js", (route) => route.abort());
  await page.getByRole("button", { name: "Report" }).click();
  await expect(
    page.getByRole("link", { name: "Email a report" }),
  ).toBeVisible();
  // Focus moves from the button that vanished to the link that replaced it.
  await expect(
    page.getByRole("link", { name: "Email a report" }),
  ).toBeFocused();
  // Still the same live document: no error page, editing still on.
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await reader.context.close();
});

test("a takedown from share-admin reaches a reader within seconds", async ({
  browser,
}) => {
  const share = await createShare();
  const reader = await open(browser, `/s/${share.id}#e=${share.e}`);
  await continueInBrowser(reader);
  execFileSync(
    "bun",
    ["scripts/share-admin.ts", "end", share.id, "--reason", "removed"],
    { env: { ...process.env, DB_PATH: hocus.dbPath }, stdio: "pipe" },
  );
  await expect(reader.page.locator(".share-bar-status")).toContainText(
    "removed by the server operator",
    { timeout: 20_000 },
  );
  await reader.context.close();
});
