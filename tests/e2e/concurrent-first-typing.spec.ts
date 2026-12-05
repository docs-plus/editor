/**
 * Two windows typing first into one empty paragraph at once (#436).
 *
 * Each window's first keystroke adds a Yjs text to the paragraph, so it
 * holds two, which ProseMirror joins into one text node. y-tiptap rewrote
 * the first Yjs text with all of it and deleted the second on the next
 * local edit, and the second's owner merged it into the first and deleted
 * it on the next remote one, so keystrokes still landing in a deleted text
 * were lost (about one run in four) or scrambled. The y-tiptap patch keeps
 * each Yjs text and edits it in place (`alignTextRuns`); the headless
 * schedules are in `tests/unit/lib/y-concurrent-first-typing.test.ts`.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { withClientVersion } from "@/lib/schema-version";

import { EditorPage } from "./helpers/editor-page";

const HOCUS_URL = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";
const WORDS = ["alpha", "bravo"] as const;
/** Either order, each word whole. */
const MERGED = new RegExp(`^(${WORDS.join("")}|${WORDS[1]}${WORDS[0]})$`);

/** A raw client on the app's server, which wrote the document. */
async function connect(name: string) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: withClientVersion(HOCUS_URL),
    name,
    document: doc,
  });
  await new Promise<void>((resolve) => provider.on("synced", () => resolve()));
  return { doc, provider };
}

/** The body paragraph's Yjs texts, joined. */
const yBody = (fragment: Y.XmlFragment) =>
  (fragment.get(1) as Y.XmlElement)
    .toArray()
    .map((text) => text.toString())
    .join("");

/** Puts the caret in the empty body paragraph, past the title. */
const caretInBody = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const editor = window.__tiptap_editor;
        const title = editor?.state.doc.firstChild;
        if (!editor || !title) return resolve();
        editor
          .chain()
          .focus()
          .setTextSelection(title.nodeSize + 1)
          .run();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

/** The page's body text, in its editor and in its copy of Yjs. */
const bodyTexts = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) return [];
    const sync = editor.state.plugins.find((plugin) =>
      (plugin as unknown as { key: string }).key.startsWith("y-sync$"),
    );
    const fragment = (
      sync?.getState(editor.state) as { type?: Y.XmlFragment } | undefined
    )?.type;
    const body = fragment?.get(1) as Y.XmlElement | undefined;
    return [
      editor.state.doc.child(1).textContent,
      body
        ?.toArray()
        .map((text) => text.toString())
        .join("") ?? "",
    ];
  });

test("two windows typing first into one empty paragraph keep both words", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const docId = `test-first-typing-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const writer = await connect(docId);
  Y.applyUpdate(
    writer.doc,
    Y.encodeStateAsUpdate(
      jsonToYDoc({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Race" }],
          },
          { type: "paragraph" },
        ],
      }),
    ),
  );
  await expect.poll(() => writer.provider.unsyncedChanges).toBe(0);

  const contexts = [await browser.newContext(), await browser.newContext()];
  try {
    const pages = await Promise.all(contexts.map((c) => c.newPage()));
    await Promise.all(
      pages.map(async (page) => {
        const editor = new EditorPage(page);
        await editor.goto(docId);
        await editor.waitForSync();
      }),
    );
    await Promise.all(pages.map(caretInBody));
    await Promise.all(pages.map((page, i) => page.keyboard.type(WORDS[i])));

    // Both editors, both windows' Yjs copies and the server settle on one
    // of the two orders, each word whole.
    await expect
      .poll(
        async () => {
          const texts = [
            ...(await Promise.all(pages.map(bodyTexts))).flat(),
            yBody(writer.doc.getXmlFragment("default")),
          ];
          return new Set(texts).size === 1 ? texts[0] : JSON.stringify(texts);
        },
        { timeout: 10_000 },
      )
      .toMatch(MERGED);
  } finally {
    writer.provider.destroy();
    for (const context of contexts) await context.close();
  }
});
