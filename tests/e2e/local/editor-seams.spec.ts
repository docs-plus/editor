import type { Page } from "@playwright/test";

import { EditorPage } from "../helpers/editor-page";
import { expect, test } from "./fixtures";

/**
 * The editor's desktop seams in the desktop renderer over the dev bridge:
 * X posts as a static link card, with no request to X (#99), and embeds and
 * remote images that wait for the user (OF2). (The Privacy link is checked
 * on the export, in desktop-seams.spec.ts.)
 */

const POST = "https://x.com/docsplus/status/1234567890123456789";
const X_HOSTS = /^https?:\/\/([^/]*\.)?(x\.com|twitter\.com|twimg\.com)\//;
const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const PHOTO = "https://picsum.photos/id/10/400/300";

/** Saves every open document now, as blur, hide and quit will. */
const flush = (page: Page) => page.evaluate(() => window.__TINYDOCY_FLUSH?.());

/** Every request the page makes, from before the first navigation. */
function recordRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  return urls;
}

const privacyRequests = (urls: string[]) =>
  urls.filter((url) => /^\/privacy\b/.test(new URL(url).pathname));

/** Pastes `text` as the clipboard would, at the caret. */
async function paste(page: Page, text: string): Promise<void> {
  await page.locator(".tiptap").evaluate((editor, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

test.describe("desktop seams in the editor", () => {
  test("an X post renders as a link card with no request to X", async ({
    page,
  }) => {
    const urls = recordRequests(page);
    await page.goto(`/?doc=${crypto.randomUUID()}`);
    await new EditorPage(page).waitForSync();

    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await paste(page, POST);

    const card = page.locator("[data-x-link-card]");
    await expect(card).toBeVisible();
    await expect(card.locator(".x-link-card__title")).toHaveText(
      "Post by @docsplus",
    );
    await expect(card.locator(".x-link-card__open")).toHaveAttribute(
      "data-href",
      POST,
    );
    await expect(page.locator(".hypermultimedia--x__content")).toHaveCount(0);

    await page.waitForLoadState("networkidle");

    // Opens the post in a new window (the shell's system browser), once.
    await page.evaluate(() => {
      const w = window as Window & { __opened?: unknown[][] };
      w.__opened = [];
      window.open = ((...args: unknown[]) => {
        w.__opened?.push(args);
        return null;
      }) as typeof window.open;
    });
    await card.locator(".x-link-card__open").click();
    expect(
      await page.evaluate(
        () => (window as Window & { __opened?: unknown[][] }).__opened,
      ),
    ).toEqual([[POST, "_blank", "noopener,noreferrer"]]);

    expect(urls.filter((url) => X_HOSTS.test(url))).toEqual([]);
    expect(privacyRequests(urls)).toEqual([]);
    expect(
      await page.locator('script[src*="platform.twitter.com"]').count(),
    ).toBe(0);
  });

  test("a document with an embed and a remote image opens with no request off the app until Load", async ({
    page,
  }) => {
    // Nothing may reach the internet: a request off the app is answered
    // here, and recorded either way.
    await page.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    );
    const editor = new EditorPage(page);
    await page.goto(`/?doc=${crypto.randomUUID()}`);
    await editor.waitForSync();
    await page.evaluate(
      ({ video, photo }) => {
        const tiptap = window.__tiptap_editor;
        tiptap?.commands.insertContentAt(tiptap.state.doc.content.size, [
          { type: "youtube", attrs: { src: video } },
          { type: "image", attrs: { src: photo, alt: "A lake" } },
          { type: "paragraph" },
        ]);
      },
      { video: VIDEO, photo: PHOTO },
    );
    await flush(page);

    const origin = new URL(page.url()).origin;
    const urls = recordRequests(page);
    const offApp = () =>
      urls.filter((url) => {
        const { protocol } = new URL(url);
        if (protocol === "data:" || protocol === "blob:") return false;
        return new URL(url).origin !== origin;
      });
    await page.reload();
    await editor.waitForSync();

    const embed = page.locator('[data-remote-media="youtube"]');
    const image = page.locator('[data-remote-media="image"]');
    await expect(embed).toBeVisible();
    await expect(embed.locator(".remote-media__title")).toHaveText(
      "YouTube video",
    );
    await expect(image).toHaveAttribute(
      "aria-label",
      "Image from picsum.photos: A lake",
    );
    await expect(image.getByRole("button")).toHaveCount(0);
    await expect(page.locator(".tiptap iframe, .tiptap img")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    // Long enough for a lazy frame or an idle prefetch to start.
    await page.waitForTimeout(1500);
    expect(offApp()).toEqual([]);

    // Load is the user's choice: the kit's player replaces the card, and
    // only then does a request leave for the embed's host.
    await embed.getByRole("button", { name: "Load YouTube video" }).click();
    await expect(page.locator(".tiptap iframe")).toHaveCount(1);
    await expect(embed).toHaveCount(0);
    await expect
      .poll(() => [...new Set(offApp().map((url) => new URL(url).host))])
      .toEqual(["www.youtube.com"]);
    await expect(image).toBeVisible();
  });

  test("Enter on a selected embed placeholder loads it, as Load does", async ({
    page,
  }) => {
    await page.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    );
    await page.goto(`/?doc=${crypto.randomUUID()}`);
    await new EditorPage(page).waitForSync();
    await page.evaluate((video) => {
      const tiptap = window.__tiptap_editor;
      tiptap?.commands.insertContentAt(tiptap.state.doc.content.size, [
        { type: "youtube", attrs: { src: video } },
        { type: "paragraph" },
      ]);
    }, VIDEO);
    const embed = page.locator('[data-remote-media="youtube"]');
    const blocks = () =>
      page.evaluate(() => window.__tiptap_editor?.state.doc.childCount);
    const before = await blocks();

    // A click on the card (not its button) selects the node, as on an image.
    await embed.locator(".remote-media__title").click();
    await expect(embed).toHaveClass(/ProseMirror-selectednode/);
    await page.keyboard.press("Enter");

    await expect(page.locator(".tiptap iframe")).toHaveCount(1);
    await expect(embed).toHaveCount(0);
    expect(await blocks()).toBe(before);
  });
});
