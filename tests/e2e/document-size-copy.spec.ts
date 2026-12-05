/**
 * Copy to a new document (#431): paste-and-clear cycles take a document
 * past `MAX_DOC_SIZE_BYTES` with its tombstones (deleted items Yjs keeps),
 * the server refuses it and the editor turns read-only. The notice offers
 * a copy: the content without its history, written under a new id and
 * listed as a tab, right after the source, once the server has it.
 *
 * Its own Hocus with a small cap, so a few cycles reach it.
 */
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import {
  type Browser,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { withClientVersion } from "@/lib/schema-version";
import { COPY_DEADLINE_MS } from "@/lib/tab-copy";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

import { EditorPage, typeInNewParagraphAtEnd } from "./helpers/editor-page";

/** Small enough that a few 300-paragraph pastes, cleared, pass it. */
const CAP = 40_000;
const PARAGRAPHS = 300;

// CSP `connect-src` pins the default collab host; this spec talks to its own.
test.use({ bypassCSP: true });
test.setTimeout(120_000);

let hocus: SpawnedHocus;

test.beforeAll(async () => {
  hocus = await spawnHocus({ MAX_DOC_SIZE_BYTES: String(CAP) });
});

test.afterAll(async () => {
  await hocus.stop();
});

/** One paste of `PARAGRAPHS` paragraphs at the end, then a clear. */
const pasteAndClear = (page: Page, cycle: number) =>
  page.evaluate(
    ({ cycle, paragraphs }) => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("editor missing");
      const title = editor.state.doc.firstChild;
      editor.commands.insertContentAt(
        editor.state.doc.content.size,
        Array.from({ length: paragraphs }, (_, i) => ({
          type: "paragraph",
          content: [{ type: "text", text: `paste ${cycle} line ${i}` }],
        })),
      );
      // Clear back to the title and one line.
      editor.commands.deleteRange({
        from: title?.nodeSize ?? 0,
        to: editor.state.doc.content.size,
      });
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: `kept after ${cycle} cycles` }],
      });
    },
    { cycle, paragraphs: PARAGRAPHS },
  );

const documentJSON = (page: Page) =>
  page.evaluate(() => window.__tiptap_editor?.getJSON() ?? null);

/** The document `name` as the server holds it, through a fresh connection. */
async function serverJSON(name: string): Promise<JSONContent> {
  const doc = new Y.Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: withClientVersion(hocus.url),
    maxAttempts: 1,
  });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name,
    document: doc,
  });
  const synced = new Promise<void>((resolve) =>
    provider.on("synced", () => resolve()),
  );
  provider.attach();
  await synced;
  const json = yXmlFragmentToProseMirrorRootNode(
    doc.getXmlFragment("default"),
    getHeadlessSchema(),
  ).toJSON() as JSONContent;
  provider.destroy();
  websocketProvider.destroy();
  return json;
}

const TABS = ".tab-bar-tab-wrapper[data-tab-id]";
const EDITOR = ".document-editor-content .ProseMirror";

/** Opens a new document on the spec's Hocus; returns its id. */
async function openSource(page: Page): Promise<string> {
  await page.addInitScript((url) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = url;
  }, hocus.url);
  const sourceId = `size-copy-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const editorPage = new EditorPage(page);
  await editorPage.goto(sourceId);
  await editorPage.waitForSync();
  return sourceId;
}

/** Pastes and clears until the server refuses the document; its content. */
async function refuseForSize(page: Page): Promise<JSONContent> {
  const notice = page.locator(".document-size-notice");
  let cycles = 0;
  await expect
    .poll(
      async () => {
        if ((await notice.count()) === 0) await pasteAndClear(page, ++cycles);
        return notice.count();
      },
      { timeout: 60_000, intervals: [100] },
    )
    .toBe(1);
  await expect(notice.getByRole("alert")).toContainText("over the size limit");
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  const source = await documentJSON(page);
  expect(source?.content?.length).toBeGreaterThan(1);
  console.log(`refused after ${cycles} paste-and-clear cycles`);
  return source as JSONContent;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The page's collab socket, with a switch that holds back document updates
 * (Hocuspocus sync messages of type update) for documents named by a UUID:
 * the copy's upload, never the source's, the tab list's or Playground's.
 */
async function holdCopyUploads(page: Page) {
  const port = new URL(hocus.url).port;
  const held: { server: WebSocketRoute; message: Buffer }[] = [];
  let holding = true;
  const isCopyUpdate = (message: Buffer) => {
    const decoder = decoding.createDecoder(new Uint8Array(message));
    const name = decoding.readVarString(decoder);
    const type = decoding.readVarUint(decoder); // 0: Sync
    if (type !== 0 || !UUID.test(name)) return false;
    return decoding.readVarUint(decoder) === 2; // 2: update
  };
  await page.routeWebSocket(
    (url) => url.port === port,
    (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (holding && typeof message !== "string" && isCopyUpdate(message)) {
          held.push({ server, message });
          return;
        }
        server.send(message);
      });
    },
  );
  return {
    held: () => held.length,
    release() {
      holding = false;
      for (const { server, message } of held.splice(0)) server.send(message);
    },
  };
}

/** Another visitor, on the same tab list. */
async function secondVisitor(browser: Browser, page: Page): Promise<Page> {
  const tabsDoc = await page.evaluate(
    () => (window as Window & { __GLOBAL_TABS_DOC?: string }).__GLOBAL_TABS_DOC,
  );
  const context = await browser.newContext({ bypassCSP: true });
  const other = await context.newPage();
  await other.addInitScript(
    ({ url, doc }) => {
      const w = window as Window & {
        __HOCUS_URL?: string;
        __GLOBAL_TABS_DOC?: string;
      };
      w.__HOCUS_URL = url;
      w.__GLOBAL_TABS_DOC = doc;
    },
    { url: hocus.url, doc: tabsDoc ?? "" },
  );
  await other.goto("/");
  await expect(other.locator(TABS)).toHaveCount(2);
  return other;
}

test("a document refused for its size is copied into a new, editable tab", async ({
  page,
}) => {
  const sourceId = await openSource(page);
  const source = await refuseForSize(page);
  const notice = page.locator(".document-size-notice");

  await notice.getByRole("button", { name: "Copy to a new document" }).click();

  // A third tab, right after the source, and the one open.
  const tabs = page.locator(TABS);
  await expect(tabs).toHaveCount(3);
  const copyId = await tabs.nth(2).getAttribute("data-tab-id");
  expect(copyId).not.toBe(sourceId);
  await expect(notice).toHaveCount(0);
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(page.locator("[data-status-pill]")).toContainText(
    "Opened a copy of “Untitled”. Comments stay with the original.",
  );
  await expect.poll(() => documentJSON(page)).toEqual(source);
  // The server holds the copy, well under the cap: its history stayed behind.
  expect(await serverJSON(copyId ?? "")).toEqual(source);

  // And it takes edits.
  await typeInNewParagraphAtEnd(page, "edited in the copy");
  await expect
    .poll(async () => JSON.stringify(await serverJSON(copyId ?? "")))
    .toContain("edited in the copy");
  await expect(notice).toHaveCount(0);
});

test("a slow upload keeps saving into one copy, unlisted until the server has it", async ({
  page,
  browser,
}) => {
  test.setTimeout(COPY_DEADLINE_MS + 120_000);
  // Routed from the start: only the copy's updates are held.
  const uploads = await holdCopyUploads(page);
  const sourceId = await openSource(page);
  const source = await refuseForSize(page);
  const other = await secondVisitor(browser, page);

  // From the keyboard.
  // Its name follows its state ("Copying…").
  const copy = page.locator(".document-size-notice").getByRole("button");
  await expect(copy).toHaveText("Copy to a new document");
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(copy).toHaveText("Copying…");
  await expect(copy).toBeFocused();
  await expect.poll(() => uploads.held()).toBeGreaterThan(0);

  // Past the deadline, still connected and unacknowledged: still saving.
  await expect(
    page.locator('.document-size-notice [role="status"]'),
  ).toHaveText("Still saving the copy…", {
    timeout: COPY_DEADLINE_MS + 10_000,
  });
  // Pressed again, it keeps waiting on the same copy.
  await page.keyboard.press("Enter");
  // Nobody sees the copy before its content is on the server.
  await expect(page.locator(TABS)).toHaveCount(2);
  await expect(other.locator(TABS)).toHaveCount(2);

  uploads.release();
  const tabs = page.locator(TABS);
  await expect(tabs).toHaveCount(3);
  const copyId = (await tabs.nth(2).getAttribute("data-tab-id")) ?? "";
  expect(UUID.test(copyId)).toBe(true);
  // Keyboard focus lands in the copy.
  await expect(page.locator(EDITOR)).toBeFocused();
  await expect(page.locator(EDITOR)).toHaveAttribute("contenteditable", "true");
  await expect.poll(() => documentJSON(page)).toEqual(source);
  // One copy, not two, and the other visitor opens it as it was copied:
  // no title seeded ahead of it.
  await page.waitForTimeout(1_000);
  await expect(tabs).toHaveCount(3);
  await expect(other.locator(TABS)).toHaveCount(3);
  await other.locator(`[data-tab-id="${copyId}"]`).click();
  await expect
    .poll(() => other.evaluate(() => window.__tiptap_editor?.getJSON() ?? null))
    .toEqual(source);
  expect(await serverJSON(copyId)).toEqual(source);
  expect(sourceId).not.toBe(copyId);
  await other.context().close();
});
