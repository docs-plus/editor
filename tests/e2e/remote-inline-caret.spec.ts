/**
 * A collaborator's hard break earlier in your paragraph (#470).
 *
 * A hard break takes one position but no text, so it leaves the
 * paragraph's text as it was and moves your caret one place on. Upstream
 * y-tiptap took that for a caret Yjs had put in the wrong block and put it
 * back at its old offset, one place early: your next keystroke after the
 * collaborator's Shift+Enter landed before the paragraph's last letter
 * (`qu|ickbrow!n`). The y-tiptap patch maps the caret through the
 * paragraph's change (`mapThroughEdit`, #496); the headless cases, smart
 * chips and the fuzzes are in `tests/unit/lib/y-remote-inline-caret.test.ts`
 * and `tests/unit/lib/y-remote-caret-judge.test.ts`.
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

/** The server's body paragraph, with `|` for a hard break. */
const serverBody = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").get(1) as Y.XmlElement)
    .toArray()
    .map((child) => (child instanceof Y.XmlText ? child.toString() : "|"))
    .join("");

/** The page's body paragraph, with `|` for a hard break. */
const pageBody = (page: Page) =>
  page.evaluate(() => {
    const parts: string[] = [];
    window.__tiptap_editor?.state.doc.child(1).forEach((node) => {
      parts.push(node.isText ? (node.text ?? "") : "|");
    });
    return parts.join("");
  });

/** Focuses the editor with the caret at `offset` in the body paragraph. */
const caretAt = (page: Page, offset: number) =>
  page.evaluate(
    (offset) =>
      new Promise<void>((resolve) => {
        const editor = window.__tiptap_editor;
        const title = editor?.state.doc.firstChild;
        if (!editor || !title) return resolve();
        editor
          .chain()
          .focus()
          .setTextSelection(title.nodeSize + 1 + offset)
          .run();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    offset,
  );

for (const [at, expected] of [
  // #470's repro.
  [2, "qu|ickbrown!"],
  // Near the end, where the split moves the letters after the break.
  [9, "quickbrow|n!"],
] as const) {
  test(`a collaborator's hard break at ${at} keeps your next keystroke at the caret`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const docId = `test-remote-break-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
              content: [{ type: "text", text: "Break" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "quickbrown" }],
            },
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
      // A's caret at the end of `quickbrown`; B presses Shift+Enter at `at`.
      await caretAt(a, 10);
      await caretAt(b, at);
      await b.keyboard.press("Shift+Enter");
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
