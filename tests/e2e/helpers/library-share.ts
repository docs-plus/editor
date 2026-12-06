/**
 * Sharing from My documents in e2e (W10): browser profiles on a spawned
 * share server, the sharing chip, and the two flows every spec starts
 * with: share a new document live, and join it from its `/s/` link.
 */
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
} from "@playwright/test";

export type Profile = { context: BrowserContext; page: Page };

/** A fresh browser profile on the server at `wsUrl`, recording copies. */
export async function libraryProfile(
  browser: Browser,
  wsUrl: string,
): Promise<Profile> {
  const context = await browser.newContext();
  await context.addInitScript((url) => {
    const w = window as Window & { __HOCUS_URL?: string; __copied?: string[] };
    w.__HOCUS_URL = url;
    w.__copied = [];
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    const write = clipboard.writeText.bind(clipboard);
    clipboard.writeText = (text: string) => {
      w.__copied?.push(text);
      return write(text).catch(() => undefined);
    };
  }, wsUrl);
  return { context, page: await context.newPage() };
}

export const libraryEditor = (page: Page) =>
  page.locator(".lw-doc .ProseMirror");
export const shareChip = (page: Page) => page.getByTestId("library-share-chip");

export function chipState(page: Page): Promise<string | null> {
  return shareChip(page).getAttribute("data-state");
}

/** `live:online` once synced; `live:connecting` while it dials again. */
export async function chipConnection(page: Page): Promise<string> {
  const chip = shareChip(page);
  return `${await chip.getAttribute("data-state")}:${await chip.getAttribute("data-connection")}`;
}

/**
 * A new document titled `title` with `body`, shared live after consent;
 * resolves to its copied edit link (`/s/<id>#e=…`).
 */
export async function shareNewDocument(
  page: Page,
  title: string,
  body: string,
): Promise<string> {
  await page.goto("/library");
  await page
    .getByRole("button", { name: "New document", exact: true })
    .first()
    .click({ timeout: 60_000 });
  await expect(libraryEditor(page)).toBeVisible({ timeout: 60_000 });
  await libraryEditor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type(body);

  await page.getByTestId("library-share").click();
  const consent = page.getByRole("dialog");
  await expect(
    consent.getByText("This browser keeps the only key"),
  ).toBeVisible();
  await consent.getByTestId("share-consent-accept").click();
  await expect.poll(() => chipState(page), { timeout: 30_000 }).toBe("live");

  await shareChip(page).click();
  await page.getByRole("button", { name: "Copy link" }).click();
  const copied = () =>
    page.evaluate(
      () => (window as Window & { __copied?: string[] }).__copied?.at(-1) ?? "",
    );
  // The link is read from the share host before it is written.
  await expect.poll(copied).toMatch(/\/s\/[0-9a-f-]{36}#e=/);
  const link = await copied();
  await page.keyboard.press("Escape");
  return link;
}

/** Joins `link` into this profile's My documents through the `/s/` page. */
export async function joinFromLink(
  page: Page,
  link: string,
  text: string,
): Promise<void> {
  await page.goto(link);
  await page.getByRole("button", { name: "Add to My documents" }).click();
  await page.waitForURL((url) => url.pathname === "/library");
  // The secret left the address bar at once.
  expect(new URL(page.url()).hash).toBe("");
  const join = page.getByRole("dialog");
  await expect(
    join.getByRole("heading", {
      name: "Add this live document to My documents?",
    }),
  ).toBeVisible({ timeout: 30_000 });
  await join.getByTestId("library-join-add").click();
  await expect(libraryEditor(page)).toContainText(text, { timeout: 30_000 });
  await expect.poll(() => chipState(page), { timeout: 30_000 }).toBe("live");
}

/** The share id in a `/s/<id>#…` link. */
export function shareIdOf(link: string): string {
  return new URL(link).pathname.split("/").at(-1) ?? "";
}
