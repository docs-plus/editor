/**
 * A collaborator's Enter, paste of paragraphs or Backspace around your
 * caret (#523), also in a list item with another item's text (#529).
 *
 * Yjs can't follow a block split: y-tiptap keeps one half of the paragraph
 * in its Yjs text and types the other half's letters again in a new block,
 * so your caret, after a letter that moved, stayed at the split and your
 * next keystroke landed at the end of the first half (`qu!` / `ickbrown`).
 * In a joined paragraph the caret was lost and went to the document's end.
 * The y-tiptap patch maps the caret through the blocks the change made
 * (`blocksAround`); the headless cases are in
 * `tests/unit/lib/y-remote-block-split-caret.test.ts` and the judge fuzz in
 * `tests/unit/lib/y-remote-caret-judge.test.ts`.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { withClientVersion } from "@/lib/schema-version";

import { EditorPage } from "./helpers/editor-page";

const HOCUS_URL = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";

/** A raw client on the app's server, which writes the document. */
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

/** A Yjs block's text blocks' text, in order (a list's items' too). */
const yTextBlocks = (block: Y.XmlElement): string[] =>
  block.nodeName === "paragraph"
    ? [
        block
          .toArray()
          .map((child) => (child instanceof Y.XmlText ? child.toString() : ""))
          .join(""),
      ]
    : block
        .toArray()
        .flatMap((child) =>
          child instanceof Y.XmlElement ? yTextBlocks(child) : [],
        );

/**
 * The server's body text blocks' text, `§` between them, without the empty
 * paragraph the editor keeps after a trailing list.
 */
const serverBody = (doc: Y.Doc) =>
  doc
    .getXmlFragment("default")
    .toArray()
    .slice(1)
    .flatMap((block) => yTextBlocks(block as Y.XmlElement))
    .filter(Boolean)
    .join("§");

/** The page's body text blocks' text, `§` between them, as `serverBody`. */
const pageBody = (page: Page) =>
  page.evaluate(() => {
    const blocks: string[] = [];
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (!node.isTextblock) return true;
      blocks.push(node.textContent);
      return false;
    });
    return blocks.slice(1).filter(Boolean).join("§");
  });

/** Focuses the editor with the caret at `offset` in body text block `block` (1 on). */
const caretAt = (page: Page, block: number, offset: number) =>
  page.evaluate(
    ([block, offset]) =>
      new Promise<void>((resolve) => {
        const editor = window.__tiptap_editor;
        if (!editor) return resolve();
        const starts: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true;
          starts.push(pos + 1);
          return false;
        });
        editor
          .chain()
          .focus()
          .setTextSelection(starts[block] + offset)
          .run();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    [block, offset] as const,
  );

const CASES: {
  name: string;
  blocks: string[];
  /** The blocks are a bullet list's items. */
  list?: boolean;
  /** A's caret: body block and offset. */
  caret: [number, number];
  /** B's caret before its edit. */
  at: [number, number];
  edit: (page: Page) => Promise<void>;
  expected: string;
}[] = [
  {
    // #523's repro: A's caret after `quick`, B presses Enter after `qu`.
    name: "an Enter before your caret",
    blocks: ["quickbrown"],
    caret: [1, 5],
    at: [1, 2],
    edit: (page) => page.keyboard.press("Enter"),
    expected: "qu§ick!brown",
  },
  {
    name: "a paste of two paragraphs before your caret",
    blocks: ["quickbrown"],
    caret: [1, 5],
    at: [1, 2],
    edit: (page) =>
      page.evaluate(() => {
        window.__tiptap_editor?.view.pasteHTML("<p>X</p><p>Y</p>");
      }),
    expected: "quX§Yick!brown",
  },
  {
    name: "a Backspace joining your paragraph to the one before",
    blocks: ["abcd", "quickbrown"],
    caret: [2, 3],
    at: [2, 0],
    edit: (page) => page.keyboard.press("Backspace"),
    expected: "abcdqui!ckbrown",
  },
  {
    // Another paragraph holds the same text: upstream's recovery, which
    // matches a block by its text, moved the caret there.
    name: "an Enter before your caret with the same text further down",
    blocks: ["quickbrown", "middle", "quickbrown"],
    caret: [1, 7],
    at: [1, 2],
    edit: (page) => page.keyboard.press("Enter"),
    expected: "qu§ickbr!own§middle§quickbrown",
  },
  {
    // #529: the same in a list. The split makes the list a new node, so
    // the other item is told apart by its own identity.
    name: "an Enter in your list item with the same text further down",
    blocks: ["quickbrown", "middle", "quickbrown"],
    list: true,
    caret: [1, 7],
    at: [1, 2],
    edit: (page) => page.keyboard.press("Enter"),
    expected: "qu§ickbr!own§middle§quickbrown",
  },
];

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

for (const { name, blocks, list, caret, at, edit, expected } of CASES) {
  test(`${name} keeps your next keystroke before the same letter`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const docId = `test-remote-split-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
              content: [{ type: "text", text: "Split" }],
            },
            ...(list
              ? [
                  {
                    type: "bulletList",
                    content: blocks.map((text) => ({
                      type: "listItem",
                      content: [paragraph(text)],
                    })),
                  },
                ]
              : blocks.map(paragraph)),
          ],
        }),
      ),
    );
    await expect.poll(() => writer.provider.unsyncedChanges).toBe(0);

    const contexts = [await browser.newContext(), await browser.newContext()];
    try {
      const [a, b] = await Promise.all(contexts.map((c) => c.newPage()));
      for (const page of [a, b]) {
        const editor = new EditorPage(page);
        await editor.goto(docId);
        await editor.waitForSync();
      }
      await caretAt(a, ...caret);
      await caretAt(b, ...at);
      await edit(b);
      await expect
        .poll(() => pageBody(a), { timeout: 10_000 })
        .toBe(expected.replace("!", ""));

      await a.keyboard.type("!");
      // Both editors and the server, once they agree.
      await expect
        .poll(
          async () => {
            const texts = [
              await pageBody(a),
              await pageBody(b),
              serverBody(writer.doc),
            ];
            return new Set(texts).size === 1 ? texts[0] : JSON.stringify(texts);
          },
          { timeout: 10_000 },
        )
        .toBe(expected);
    } finally {
      writer.provider.destroy();
      for (const context of contexts) await context.close();
    }
  });
}
