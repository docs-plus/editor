/**
 * Two windows typing first into one empty paragraph at once (#436).
 *
 * Each window's first keystroke adds a Yjs text to the paragraph, so it
 * holds two, which ProseMirror joins into one text node. y-tiptap rewrote
 * the first Yjs text with all of it and deleted the second on the next
 * local edit, and the second's owner merged it into the first and deleted
 * it on the next remote one, so keystrokes still landing in a deleted text
 * were lost (about one run in four) or scrambled. The y-tiptap patch keeps
 * each Yjs text and edits it in place (`alignInlineChildren`); the headless
 * schedules are in `tests/unit/lib/y-concurrent-first-typing.test.ts`.
 *
 * A hard break both windows then add at once into that paragraph (#445)
 * took y-tiptap's old rewrite, which doubled a word in every run
 * (`alphabravo|xybravo|zw`); the patch inserts each break between the
 * texts or splits only the text it lands in.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { type Browser, expect, type Page, test } from "@playwright/test";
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

/** The body paragraph's Yjs texts, joined, with `|` for a hard break. */
const yBody = (fragment: Y.XmlFragment) =>
  (fragment.get(1) as Y.XmlElement)
    .toArray()
    .map((child) => (child instanceof Y.XmlText ? child.toString() : "|"))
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

/**
 * The page's body text, in its editor and in its copy of Yjs, with `|` for
 * a hard break.
 */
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
    const pm: string[] = [];
    editor.state.doc.child(1).forEach((node) => {
      pm.push(node.isText ? (node.text ?? "") : "|");
    });
    return [
      pm.join(""),
      // The page's own yjs: an element has a node name, a text has none.
      body
        ?.toArray()
        .map((child) => ("nodeName" in child ? "|" : child.toString()))
        .join("") ?? "",
    ];
  });

/** Both editors, both windows' Yjs copies and the server, once they agree. */
const settled = async (pages: Page[], server: Y.Doc) => {
  const texts = [
    ...(await Promise.all(pages.map(bodyTexts))).flat(),
    yBody(server.getXmlFragment("default")),
  ];
  return new Set(texts).size === 1 ? texts[0] : JSON.stringify(texts);
};

/** Two windows on a fresh document whose body is one empty paragraph. */
async function race(
  browser: Browser,
  run: (pages: Page[], server: Y.Doc) => Promise<void>,
) {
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
    await run(pages, writer.doc);
  } finally {
    writer.provider.destroy();
    for (const context of contexts) await context.close();
  }
}

test("two windows typing first into one empty paragraph keep both words", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  await race(browser, async (pages, server) => {
    // Both editors, both windows' Yjs copies and the server settle on one
    // of the two orders, each word whole.
    await expect
      .poll(() => settled(pages, server), { timeout: 10_000 })
      .toMatch(MERGED);
  });
});

test("two windows adding a hard break at once next to their words keep everything", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  await race(browser, async (pages, server) => {
    await expect
      .poll(() => settled(pages, server), { timeout: 10_000 })
      .toMatch(MERGED);
    // The paragraph holds one Yjs text per window. Both add a break at
    // their caret, after their word, and type on, at once.
    await Promise.all(pages.map((page) => page.keyboard.press("Shift+Enter")));
    const more = ["xy", "zw"];
    await Promise.all(pages.map((page, i) => page.keyboard.type(more[i])));
    // Every letter and both breaks once, everywhere.
    const sorted = (text: string) => [...text].sort().join("");
    await expect
      .poll(
        async () => {
          const text = await settled(pages, server);
          return sorted(text) === sorted(`${WORDS.join("")}${more.join("")}||`)
            ? "whole"
            : text;
        },
        { timeout: 10_000 },
      )
      .toBe("whole");
  });
});
