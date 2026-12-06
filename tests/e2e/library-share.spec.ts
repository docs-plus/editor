/**
 * W10's exit test (web library §8, roadmap W10): share a document from My
 * documents, join it into a second browser's My documents through the
 * `/s/` page, edit on both sides, then stop sharing and the second browser
 * sees the link end. Against a real share server (its own spawned Hocus,
 * `HOCUS_SHARES=on`, images read-only as in production).
 *
 * Needs the Next.js dev server built with `NEXT_PUBLIC_LIBRARY=1`,
 * `NEXT_PUBLIC_SHARES=1` and `NEXT_PUBLIC_LIBRARY_SHARING=1` (CI sets
 * them); skipped otherwise.
 */
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

// The library's CSP pins the build's Hocus; this spec talks to its own.
test.use({ bypassCSP: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.skip(
  process.env.NEXT_PUBLIC_LIBRARY_SHARING !== "1",
  "needs a build with NEXT_PUBLIC_LIBRARY_SHARING=1",
);

let hocus: SpawnedHocus;

test.beforeAll(async ({ baseURL }) => {
  hocus = await spawnHocus({
    HOCUS_SHARES: "on",
    HOCUS_COMMENTS: "on",
    HOCUS_ASSETS: "readonly",
    HOCUS_SHARE_ORIGINS: new URL(baseURL ?? "http://localhost:3000").origin,
    SHARE_CREATION_RATE_LIMIT: "100",
  });
});

test.afterAll(async () => {
  await hocus?.stop();
});

/** A fresh browser profile on the spawned server, recording what it copies. */
async function profile(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await context.addInitScript((wsUrl) => {
    const w = window as Window & { __HOCUS_URL?: string; __copied?: string[] };
    w.__HOCUS_URL = wsUrl;
    w.__copied = [];
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    const write = clipboard.writeText.bind(clipboard);
    clipboard.writeText = (text: string) => {
      w.__copied?.push(text);
      return write(text).catch(() => undefined);
    };
  }, hocus.url);
  return { context, page: await context.newPage() };
}

const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const chip = (page: Page) => page.getByTestId("library-share-chip");

async function chipState(page: Page): Promise<string | null> {
  return chip(page).getAttribute("data-state");
}

test("share from My documents, join in a second browser, edit, then stop sharing", async ({
  browser,
}) => {
  const marker = `Shared ${Date.now()}`;
  const owner = await profile(browser);
  const guest = await profile(browser);
  try {
    // Owner: a new document, shared live after consent.
    const a = owner.page;
    await a.goto("/library");
    await a
      .getByRole("button", { name: "New document", exact: true })
      .first()
      .click({ timeout: 60_000 });
    await expect(editor(a)).toBeVisible({ timeout: 60_000 });
    await editor(a).locator("h1").first().click();
    await a.keyboard.type("Shared plan");
    await a.keyboard.press("Enter");
    await a.keyboard.type(marker);

    await a.getByTestId("library-share").click();
    const consent = a.getByRole("dialog");
    await expect(
      consent.getByText("This browser keeps the only key"),
    ).toBeVisible();
    await consent.getByTestId("share-consent-accept").click();
    await expect.poll(() => chipState(a), { timeout: 30_000 }).toBe("live");
    // The first share makes the backup reminder due at once (§8.2).
    await expect(
      a.getByRole("button", { name: "Back up your documents" }),
    ).toBeVisible({ timeout: 10_000 });

    await chip(a).click();
    await a.getByRole("button", { name: "Copy link" }).click();
    const copied = () =>
      a.evaluate(
        () =>
          (window as Window & { __copied?: string[] }).__copied?.at(-1) ?? "",
      );
    // The link is read from the share host before it is written.
    await expect.poll(copied).toMatch(/\/s\/[0-9a-f-]{36}#e=/);
    const link = await copied();
    await a.keyboard.press("Escape");

    // Guest: the /s/ page hands the link to My documents, which asks first.
    const b = guest.page;
    await b.goto(link);
    await b.getByRole("button", { name: "Add to My documents" }).click();
    await b.waitForURL((url) => url.pathname === "/library");
    // The secret left the address bar at once.
    expect(new URL(b.url()).hash).toBe("");
    const join = b.getByRole("dialog");
    await expect(
      join.getByRole("heading", {
        name: "Add this live document to My documents?",
      }),
    ).toBeVisible({ timeout: 30_000 });
    await join.getByTestId("library-join-add").click();
    await expect(editor(b)).toContainText(marker, { timeout: 30_000 });
    await expect.poll(() => chipState(b), { timeout: 30_000 }).toBe("live");
    // Joined, not owned: nothing to manage, no stop-sharing key.
    await chip(b).click();
    await expect(b.getByRole("button", { name: "Manage sharing" })).toHaveCount(
      0,
    );
    await b.keyboard.press("Escape");

    // Both edit; each sees the other.
    await editor(b).getByText(marker).click();
    await b.keyboard.press("End");
    await b.keyboard.type(" and the guest");
    await expect(editor(a)).toContainText(`${marker} and the guest`, {
      timeout: 20_000,
    });
    await editor(a).getByText("Shared plan").click();
    await a.keyboard.press("End");
    await a.keyboard.type(" v2");
    await expect(editor(b)).toContainText("Shared plan v2", {
      timeout: 20_000,
    });

    // Owner stops sharing: Local again here, Ended for the guest.
    await chip(a).click();
    await a.getByRole("button", { name: "Manage sharing" }).click();
    await a.getByRole("button", { name: "Stop sharing…" }).click();
    await a.getByRole("button", { name: "Stop sharing", exact: true }).click();
    await expect(a.getByTestId("library-share")).toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(() => chipState(b), { timeout: 30_000 }).toBe("ended");
    await chip(b).click();
    await expect(
      b.getByText("The person who shared this stopped sharing."),
    ).toBeVisible();
    // The guest keeps its copy.
    await expect(editor(b)).toContainText(`${marker} and the guest`);
  } finally {
    await owner.context.close();
    await guest.context.close();
  }
});
