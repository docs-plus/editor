import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { EditorPage } from "./helpers/editor-page";
import { getPlaywrightModifierKey } from "./helpers/playwright-modifier-key";

/**
 * `?doc=<id>#<heading>` links in the sandbox (search-linking §4.8): on
 * load and when followed inside a document. Each test gets its own tab
 * list (`__GLOBAL_TABS_DOC`) with two documents after the Playground.
 */

const HEADING_ID = "far-heading";
const EXTERNAL = "https://external.example/page";

interface Sandbox {
  alpha: string;
  beta: string;
}

const tab = (page: Page, id: string) =>
  page.locator(`[data-tab-id="${id}"] [role="tab"]`);

function paragraph(text: string): JSONContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function link(text: string, href: string): JSONContent {
  return {
    type: "text",
    text,
    marks: [{ type: "hyperlink", attrs: { href } }],
  };
}

/** Beta: long enough that its far heading starts well below the fold. */
function betaContent(): JSONContent {
  const filler = Array.from({ length: 40 }, (_, i) =>
    paragraph(`Filler paragraph ${i + 1} keeps the heading off screen.`),
  );
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Beta" }],
      },
      ...filler,
      {
        type: "heading",
        attrs: { level: 2, "data-toc-id": HEADING_ID, id: HEADING_ID },
        content: [{ type: "text", text: "Far section" }],
      },
      ...filler,
    ],
  };
}

function alphaContent(origin: string, beta: string): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Alpha" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          link("the beta section", `${origin}/?doc=${beta}#${HEADING_ID}`),
          { type: "text", text: " or " },
          link("an outside page", EXTERNAL),
          { type: "text", text: "." },
        ],
      },
    ],
  };
}

/** Isolated tabs for every page of the context, Alpha active on each load. */
async function isolateTabs(context: BrowserContext): Promise<Sandbox> {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const sandbox = { alpha: `dl-a-${nonce}`, beta: `dl-b-${nonce}` };
  await context.addInitScript(
    ({ tabsDoc, state }) => {
      (window as Window & { __GLOBAL_TABS_DOC?: string }).__GLOBAL_TABS_DOC =
        tabsDoc;
      localStorage.setItem("tinydocy-tabs", JSON.stringify(state));
    },
    {
      tabsDoc: `global-tabs-dl-${nonce}`,
      state: {
        tabs: [
          { id: "playground", title: "Playground", createdAt: 0 },
          { id: sandbox.alpha, title: "Alpha", createdAt: 1 },
          { id: sandbox.beta, title: "Beta", createdAt: 2 },
        ],
        activeTabId: sandbox.alpha,
      },
    },
  );
  return sandbox;
}

/** Writes both documents to the server, then leaves Alpha open. */
async function seedDocuments(page: Page, sandbox: Sandbox): Promise<void> {
  const ep = new EditorPage(page);
  await page.goto("/");
  await expect(tab(page, sandbox.alpha)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await ep.waitForSync();
  const origin = new URL(page.url()).origin;
  await ep.setContent(alphaContent(origin, sandbox.beta));
  await ep.expectSavedToServer();

  await tab(page, sandbox.beta).click();
  await expect(tab(page, sandbox.beta)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await ep.waitForSync();
  await ep.setContent(betaContent());
  await ep.expectSavedToServer();

  await tab(page, sandbox.alpha).click();
  await ep.waitForSync();
  await expect(page.locator(".tiptap h1")).toHaveText("Alpha");
}

/** The far heading sits at the top of the viewport with the caret at its end. */
async function expectAtFarHeading(page: Page): Promise<void> {
  await expect(page.locator(".tiptap h1")).toHaveText("Beta");
  const heading = page.locator(`.tiptap [data-toc-id="${HEADING_ID}"]`);
  await expect
    .poll(async () => (await heading.boundingBox())?.y ?? -1, {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => (await heading.boundingBox())?.y ?? Infinity, {
      timeout: 10_000,
    })
    .toBeLessThan(200);
  const caret = await page.evaluate((id) => {
    const editor = window.__tiptap_editor;
    if (!editor) return null;
    let end = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs["data-toc-id"] === id) end = offset + node.nodeSize - 1;
    });
    const { from, to } = editor.state.selection;
    return { end, from, to };
  }, HEADING_ID);
  expect(caret).not.toBeNull();
  expect(caret?.end).toBeGreaterThan(0);
  expect(caret?.from).toBe(caret?.end);
  expect(caret?.to).toBe(caret?.end);
}

test.describe("sandbox ?doc= links", () => {
  test("loading /?doc=<listed id>#heading opens that tab at the heading and cleans the URL", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);

    await page.goto(`/?keep=1&doc=${sandbox.beta}#${HEADING_ID}`);

    await expect(tab(page, sandbox.beta)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectAtFarHeading(page);
    const url = new URL(page.url());
    expect(url.pathname).toBe("/");
    expect(url.search).toBe("?keep=1");
    expect(url.hash).toBe("");
  });

  test("the Playground opens by its id", async ({ page, context }) => {
    const sandbox = await isolateTabs(context);
    await page.goto("/");
    await expect(tab(page, sandbox.alpha)).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await page.goto("/?doc=playground");

    await expect(tab(page, "playground")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect.poll(() => page.url()).not.toContain("doc=");
  });

  test("an unlisted or refused id leaves the active tab alone and is stripped", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    const ep = new EditorPage(page);
    await page.goto("/");
    await expect(tab(page, sandbox.alpha)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const tabsBefore = await page.locator("[data-tab-id]").count();

    for (const id of [
      `dl-unlisted-${Date.now()}`,
      "global-tabs",
      "x".repeat(65),
      "%3Cimg%20src%3Dx%3E",
    ]) {
      await page.goto(`/?doc=${id}#${HEADING_ID}`);
      await ep.waitForSync();
      await expect.poll(() => new URL(page.url()).search).toBe("");
      expect(new URL(page.url()).hash).toBe("");
      await expect(tab(page, sandbox.alpha)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.locator("[data-tab-id]")).toHaveCount(tabsBefore);
    }
  });

  test("clicking an in-document ?doc= link switches tabs in place; other links still open a new tab", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);
    await context.route("https://external.example/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "ok" }),
    );
    const preview = page.locator(".hyperlink-preview-popover");

    // An outside link: the preview's open makes a new browser tab, as before.
    await page.locator(".tiptap a", { hasText: "an outside page" }).click();
    await expect(preview).toBeVisible();
    const [external] = await Promise.all([
      context.waitForEvent("page"),
      preview.locator("a").first().click(),
    ]);
    await expect.poll(() => external.url()).toBe(EXTERNAL);
    await external.close();
    await page.bringToFront();

    // A `?doc=` link: same page, no load, Beta at its heading.
    const pages = context.pages().length;
    await page.evaluate(() => {
      (window as Window & { __noReload?: boolean }).__noReload = true;
    });
    await page.locator(".tiptap a", { hasText: "the beta section" }).click();
    await expect(preview).toBeVisible();
    await preview.locator("a").first().click();

    await expect(tab(page, sandbox.beta)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectAtFarHeading(page);
    // The card of a link in a document that is gone doesn't linger.
    await expect(preview).toBeHidden();
    expect(
      await page.evaluate(
        () => (window as Window & { __noReload?: boolean }).__noReload,
      ),
    ).toBe(true);
    expect(context.pages()).toHaveLength(pages);
    expect(new URL(page.url()).search).toBe("");
  });

  test("Mod-click on a ?doc= link opens a new tab that honours it", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);

    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      page
        .locator(".tiptap a", { hasText: "the beta section" })
        .click({ modifiers: [getPlaywrightModifierKey()] }),
    ]);

    await expect(tab(opened, sandbox.beta)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectAtFarHeading(opened);
    await expect.poll(() => new URL(opened.url()).search).toBe("");
    // The page it came from stays where it was.
    await expect(tab(page, sandbox.alpha)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
