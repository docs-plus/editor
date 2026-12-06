/**
 * A collaborator's Enter, paste of paragraphs or Backspace around your
 * caret (#523).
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

/** The server's body blocks' text, `§` between blocks. */
const serverBody = (doc: Y.Doc) =>
  doc
    .getXmlFragment("default")
    .toArray()
    .slice(1)
    .map((block) =>
      (block as Y.XmlElement)
        .toArray()
        .map((child) => (child instanceof Y.XmlText ? child.toString() : ""))
        .join(""),
    )
    .join("§");

/** The page's body blocks' text, `§` between blocks. */
const pageBody = (page: Page) =>
  page.evaluate(() => {
    const blocks: string[] = [];
    window.__tiptap_editor?.state.doc.forEach((block, _, index) => {
      if (index > 0) blocks.push(block.textContent);
    });
    return blocks.join("§");
  });

/** Focuses the editor with the caret at `offset` in body block `block` (1 on). */
const caretAt = (page: Page, block: number, offset: number) =>
  page.evaluate(
    ([block, offset]) =>
      new Promise<void>((resolve) => {
        const editor = window.__tiptap_editor;
        if (!editor) return resolve();
        let start = 0;
        for (let i = 0; i < block; i += 1) {
          start += editor.state.doc.child(i).nodeSize;
        }
        editor
          .chain()
          .focus()
          .setTextSelection(start + 1 + offset)
          .run();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    [block, offset] as const,
  );

const CASES: {
  name: string;
  blocks: string[];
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
];

for (const { name, blocks, caret, at, edit, expected } of CASES) {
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
            ...blocks.map((text) => ({
              type: "paragraph",
              content: [{ type: "text", text }],
            })),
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
