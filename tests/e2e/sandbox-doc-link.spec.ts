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
const MID_HEADING_ID = "mid-heading";
const CHIP = "[data-continue-chip]";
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

/**
 * Beta: long enough that its far heading starts well below the fold, with
 * a mid heading for a stored Continue entry.
 */
function betaContent(): JSONContent {
  const filler = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      paragraph(`Filler paragraph ${from + i} keeps the heading off screen.`),
    );
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Beta" }],
      },
      ...filler(1, 10),
      {
        type: "heading",
        attrs: { level: 2, "data-toc-id": MID_HEADING_ID, id: MID_HEADING_ID },
        content: [{ type: "text", text: "Mid section" }],
      },
      ...filler(11, 30),
      {
        type: "heading",
        attrs: { level: 2, "data-toc-id": HEADING_ID, id: HEADING_ID },
        content: [{ type: "text", text: "Far section" }],
      },
      ...filler(41, 40),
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

/** The caret sits at the end of the far heading. */
const caretAtFarHeading = (page: Page) =>
  page.evaluate((id) => {
    const editor = window.__tiptap_editor;
    if (!editor) return false;
    let end = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs["data-toc-id"] === id) end = offset + node.nodeSize - 1;
    });
    return end > 0 && editor.state.selection.head === end;
  }, HEADING_ID);

const serverSynced = (page: Page) =>
  page.locator(".document-editor-content").getAttribute("data-server-synced");

/**
 * Holds every message the server sends about `docId` (its auth and sync
 * replies) on sockets opened from now on, so the document opens from the
 * device copy and stays unsynced until `release`.
 */
async function holdServerSync(page: Page, docId: string) {
  let holding = true;
  const held: { deliver: () => void }[] = [];
  const name = Buffer.from(docId);
  await page.routeWebSocket(
    // Hocus, not the dev server's hot reload.
    (url) => !url.pathname.startsWith("/_next"),
    (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        const about =
          typeof message !== "string" &&
          message.subarray(0, 200).includes(name);
        if (holding && about) {
          held.push({ deliver: () => ws.send(message) });
          return;
        }
        ws.send(message);
      });
    },
  );
  return {
    release() {
      holding = false;
      for (const { deliver } of held.splice(0)) deliver();
    },
  };
}

/** Loads `/?doc=<beta>#far-heading` with Beta's server sync held. */
async function openHeld(page: Page, sandbox: Sandbox) {
  const hold = await holdServerSync(page, sandbox.beta);
  await page.goto(`/?doc=${sandbox.beta}#${HEADING_ID}`);
  await expect(tab(page, sandbox.beta)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Open and editable from the device copy, not yet synced.
  await expect(page.locator(".tiptap h1")).toHaveText("Beta");
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  expect(await serverSynced(page)).toBe("false");
  return hold;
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

  test("a link's heading wins over the Continue chip's stored section", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);
    await page.evaluate(
      ({ beta, id }) =>
        localStorage.setItem(
          "tinydocy-continue",
          JSON.stringify({ v: 1, docs: { [beta]: { id, at: Date.now() } } }),
        ),
      { beta: sandbox.beta, id: MID_HEADING_ID },
    );

    await page.goto(`/?doc=${sandbox.beta}#${HEADING_ID}`);
    await expectAtFarHeading(page);
    // The chip loads when the page idles and decides at the server sync.
    await page.waitForTimeout(3_000);
    await expect(page.locator(CHIP)).toHaveCount(0);

    // An ordinary visit to the same document still gets an offer.
    await tab(page, sandbox.alpha).click();
    await new EditorPage(page).waitForSync();
    await tab(page, sandbox.beta).click();
    await new EditorPage(page).waitForSync();
    await expect(page.locator(CHIP)).toBeVisible();
  });

  test("a heading jump waits for a late sync and gives way to the reader", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);
    // Beta's device copy is written after its debounce.
    await page.waitForTimeout(2_000);

    // Untouched, the jump lands once the server answers.
    let hold = await openHeld(page, sandbox);
    hold.release();
    await expectAtFarHeading(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });

    // A click in the text before the sync: the reader chose where to be.
    hold = await openHeld(page, sandbox);
    const first = page.locator(".tiptap p").first();
    await first.click();
    hold.release();
    await expect.poll(() => serverSynced(page)).toBe("true");
    await page.waitForTimeout(500);
    expect(await caretAtFarHeading(page)).toBe(false);
    await expect(first).toBeInViewport();
    await page.unrouteAll({ behavior: "ignoreErrors" });

    // Another tab before the sync: nothing jumps there or on coming back.
    hold = await openHeld(page, sandbox);
    await tab(page, sandbox.alpha).click();
    hold.release();
    await expect(page.locator(".tiptap h1")).toHaveText("Alpha");
    await tab(page, sandbox.beta).click();
    await new EditorPage(page).waitForSync();
    await page.waitForTimeout(500);
    expect(await caretAtFarHeading(page)).toBe(false);
    await expect(page.locator(".tiptap h1")).toBeInViewport();
  });

  test("in reading mode the link's card switches tabs in place", async ({
    page,
    context,
  }) => {
    const sandbox = await isolateTabs(context);
    await seedDocuments(page, sandbox);
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(true));
    await expect(page.locator(".tiptap")).toHaveAttribute(
      "contenteditable",
      "false",
    );

    // A click shows the card; Alpha stays open until its link is followed.
    await page.locator(".tiptap a", { hasText: "the beta section" }).click();
    const preview = page.locator(".hyperlink-preview-popover");
    await expect(preview).toBeVisible();
    await expect(tab(page, sandbox.alpha)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const pages = context.pages().length;
    await preview.locator("a").first().click();

    await expect(tab(page, sandbox.beta)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectAtFarHeading(page);
    expect(context.pages()).toHaveLength(pages);
  });

  test("Mod-click and middle-click on a ?doc= link open a new tab that honours it", async ({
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
    await opened.close();

    // The middle button opens one too.
    const [middle] = await Promise.all([
      context.waitForEvent("page"),
      page
        .locator(".tiptap a", { hasText: "the beta section" })
        .click({ button: "middle" }),
    ]);
    await expect(tab(middle, sandbox.beta)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectAtFarHeading(middle);
  });
});
