/**
 * Copy to a new document (#431): paste-and-clear cycles take a document
 * past `MAX_DOC_SIZE_BYTES` with its tombstones (deleted items Yjs keeps),
 * the server refuses it and the editor turns read-only. The notice offers
 * a copy: the content without its history, in a new tab that opens
 * editable once the server has it.
 *
 * Its own Hocus with a small cap, so a few cycles reach it.
 */
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { withClientVersion } from "@/lib/schema-version";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

import { EditorPage, typeInNewParagraphAtEnd } from "./helpers/editor-page";

/** Small enough that a few 300-paragraph pastes, cleared, pass it. */
const CAP = 40_000;
const PARAGRAPHS = 300;

// CSP `connect-src` pins the default collab host; this spec talks to its own.
test.use({ bypassCSP: true });
test.setTimeout(90_000);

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

test("a document refused for its size is copied into a new, editable tab", async ({
  page,
}) => {
  await page.addInitScript((url) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = url;
  }, hocus.url);
  const sourceId = `size-copy-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const editorPage = new EditorPage(page);
  await editorPage.goto(sourceId);
  await editorPage.waitForSync();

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
  await expect(notice).toContainText("over the size limit");
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  const source = await documentJSON(page);
  expect(source?.content?.length).toBeGreaterThan(1);

  await notice.getByRole("button", { name: "Copy to a new document" }).click();

  // A third tab, after the Playground and the source, and the one open.
  const tabs = page.locator(".tab-bar-tab-wrapper[data-tab-id]");
  await expect(tabs).toHaveCount(3);
  const copyId = await tabs.nth(2).getAttribute("data-tab-id");
  expect(copyId).not.toBe(sourceId);
  await expect(notice).toHaveCount(0);
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "true",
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
  console.log(`refused after ${cycles} paste-and-clear cycles`);
});
