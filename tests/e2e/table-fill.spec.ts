/**
 * A ragged table is filled out once (#415). prosemirror-tables' `fixTables`
 * filled a short row with a step of its own, and y-tiptap hands the raw
 * table back, as Yjs holds it, on every remote change, so in a writable
 * window each collaborator keystroke refilled it: 14 s at 14,000 rows.
 * The table guard now fills it in one cached step.
 *
 * The fill never reaches Yjs from a window (#423): its next local edit
 * wrote it, which at 14,000 rows passed the size cap (the editor went
 * read-only), and two windows whose first edits crossed both wrote it,
 * doubling the cells. A window writes only the rows it edits; Hocus fills
 * a table that is ragged when the document loads, before anyone syncs.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { withClientVersion } from "@/lib/schema-version";
import { budget } from "@/tests/helpers/time-budget";

import { EditorPage } from "./helpers/editor-page";

const HOCUS_URL = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";
const ROWS = 14_000;

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (value: string): JSONContent => ({
  type: "tableCell",
  content: [{ type: "paragraph", content: value ? [text(value)] : undefined }],
});

/** Two cells above `rows` one-cell rows: every row but the first is short. */
const ragged = (rows: number): JSONContent => ({
  type: "table",
  content: [
    { type: "tableRow", content: [cell("a"), cell("b")] },
    ...Array.from({ length: rows }, (_, i) => ({
      type: "tableRow",
      content: [cell(`r${i}`)],
    })),
  ],
});

const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Fill")] },
    { type: "paragraph" },
    ...blocks,
  ],
});

/** A raw client on the app's server, as any other client could be. */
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

type Client = Awaited<ReturnType<typeof connect>>;

/** Waits until Hocus has unloaded `name` and loads it afresh, filled. */
async function reloadedFilled(name: string) {
  await expect
    .poll(
      async () => {
        const reader = await connect(name);
        const widths = yRowWidths(reader);
        reader.provider.destroy();
        return widths.length > 0 && widths.every((n) => n === widths[0]);
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBe(true);
}

/** Waits until the server has everything `client` wrote. */
const flushed = (client: Client) =>
  expect
    .poll(() => client.provider.unsyncedChanges, { timeout: 30_000 })
    .toBe(0);

/** Each row's cell count, as `client`'s copy of Yjs holds the table. */
const yRowWidths = (client: Client) => {
  const table = client.doc
    .getXmlFragment("default")
    .toArray()
    .find((el) => (el as Y.XmlElement).nodeName === "table") as
    | Y.XmlElement
    | undefined;
  return table?.toArray().map((row) => (row as Y.XmlElement).length) ?? [];
};

/** Each row's cell count, as the page's editor holds the table. */
const rowWidths = (page: Page) =>
  page.evaluate(() => {
    let widths: number[] = [];
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (node.type.name !== "table") return true;
      widths = node.children.map((row) => row.childCount);
      return false;
    });
    return widths;
  });

/** Every row's cell count, as a count of each width. */
const tally = (widths: number[]) =>
  widths.reduce<Record<number, number>>((counts, width) => {
    counts[width] = (counts[width] ?? 0) + 1;
    return counts;
  }, {});

/** The page's document past its title, whose ids each window makes up. */
const pastTitle = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      window.__tiptap_editor?.state.doc.toJSON().content?.slice(1),
    ),
  );

const titleStartsWith = (page: Page, prefix: string) =>
  page.waitForFunction(
    (p) => window.__tiptap_editor?.state.doc.child(0).textContent.startsWith(p),
    prefix,
    { polling: "raf", timeout: 60_000 },
  );

/**
 * Two writable windows open on a new document; then a raw client inserts
 * a ragged table of `rows` short rows, which reaches both at once.
 */
async function twoWindowsGetRaggedTable(browser: Browser, rows: number) {
  const docId = `test-fill-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const writer = await connect(docId);
  Y.applyUpdate(writer.doc, Y.encodeStateAsUpdate(jsonToYDoc(docWith())));
  await flushed(writer);

  const contexts = [await browser.newContext(), await browser.newContext()];
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  for (const page of pages) {
    const editor = new EditorPage(page);
    await editor.goto(docId);
    await editor.waitForSync();
  }

  const blocks = jsonToYDoc(docWith(ragged(rows), { type: "paragraph" }))
    .getXmlFragment("default")
    .slice(2)
    .map((el) => (el as Y.XmlElement).clone());
  writer.doc.getXmlFragment("default").insert(2, blocks);
  await flushed(writer);
  for (const page of pages)
    await page.waitForFunction(
      // maybeChild: child() throws until the table has arrived.
      (n) =>
        window.__tiptap_editor?.state.doc.maybeChild(2)?.childCount === n + 1,
      rows,
      { timeout: 60_000 },
    );

  // Both filled it out, and neither wrote the fill.
  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 2: rows + 1 });
  await pages[0].waitForTimeout(1000);
  expect(tally(yRowWidths(writer))).toEqual({ 1: rows, 2: 1 });

  const close = async () => {
    writer.provider.destroy();
    for (const context of contexts) await context.close();
  };
  return { docId, writer, pages, close };
}

test("two writable windows fill 14,000 short rows once and take remote keystrokes at once", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { writer, pages, close } = await twoWindowsGetRaggedTable(
    browser,
    ROWS,
  );

  // Each collaborator keystroke used to refill the table, a step per row:
  // 14 s each.
  const title = (writer.doc.getXmlFragment("default").get(0) as Y.XmlElement)
    .firstChild as Y.XmlText;
  const times: number[][] = [[], []];
  for (let i = 1; i <= 3; i += 1) {
    const start = Date.now();
    title.insert(0, "a");
    await Promise.all(
      pages.map(async (page, p) => {
        await titleStartsWith(page, "a".repeat(i));
        times[p].push(Date.now() - start);
      }),
    );
  }
  for (const list of times) list.sort((a, b) => a - b);
  console.info(
    `${ROWS} short rows, two writable windows: remote keystrokes ${times.map((list) => list.join(", ")).join(" / ")} ms`,
  );
  // About 335 ms locally; a busy shared runner has measured 2.4 s. The
  // budget still fails the old refill (9-14 s) by a wide margin.
  for (const list of times) expect(list[1]).toBeLessThan(budget(1500));
  // Still nothing written.
  expect(tally(yRowWidths(writer))).toEqual({ 1: ROWS, 2: 1 });
  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 2: ROWS + 1 });

  // Each window's own edit is saved without the fill: its write (about
  // 1.3 MB) went past the size cap, and the editor went read-only.
  for (const [i, page] of pages.entries())
    await page.evaluate(
      (word) => window.__tiptap_editor?.commands.insertContentAt(1, word),
      `w${i} `,
    );
  await expect
    .poll(
      () =>
        (
          writer.doc.getXmlFragment("default").get(0) as Y.XmlElement
        ).toString(),
      { timeout: 30_000 },
    )
    .toMatch(/w[01] w[01] /);
  for (const page of pages)
    expect(await page.evaluate(() => window.__tiptap_editor?.isEditable)).toBe(
      true,
    );
  expect(tally(yRowWidths(writer))).toEqual({ 1: ROWS, 2: 1 });
  await close();
});

test("two writable windows that fill at once converge without duplicating cells", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rows = 2000;
  const { docId, pages, close } = await twoWindowsGetRaggedTable(browser, rows);

  // Each window edits in turn, each edit reaching the other first. The
  // first edit writes no fill; the second writes the row it edits.
  await pages[0].evaluate(() =>
    window.__tiptap_editor?.chain().focus().insertContentAt(1, "A ").run(),
  );
  await titleStartsWith(pages[1], "A ");
  await pages[1].evaluate(() => {
    const editor = window.__tiptap_editor;
    let at = -1;
    editor?.state.doc.descendants((node, pos) => {
      // Into the cell filled in after "r7".
      if (node.isText && node.text === "r7") at = pos + 2 + 4;
    });
    editor?.chain().focus().setTextSelection(at).insertContent("B").run();
  });
  await expect
    .poll(
      async () => (await pastTitle(pages[0])) === (await pastTitle(pages[1])),
      { timeout: 60_000 },
    )
    .toBe(true);
  expect(await pastTitle(pages[0])).toContain('"text":"B"');

  // Yjs holds the edited row filled, the rest as written, none twice.
  const reader = await connect(docId);
  await expect
    .poll(() => JSON.stringify(tally(yRowWidths(reader))), { timeout: 60_000 })
    .toBe(JSON.stringify({ 1: rows - 1, 2: 2 }));
  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 2: rows + 1 });
  reader.provider.destroy();
  await close();
});

test("Hocus fills a stored ragged table once, and two windows typing in its filled cells at once add no cell twice", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rows = 300;
  const docId = `test-fill-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const writer = await connect(docId);
  Y.applyUpdate(
    writer.doc,
    Y.encodeStateAsUpdate(jsonToYDoc(docWith(ragged(rows)))),
  );
  await flushed(writer);
  writer.provider.destroy();
  // Filled on the next load, under the server's id.
  await reloadedFilled(docId);

  const contexts = [await browser.newContext(), await browser.newContext()];
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  await Promise.all(
    pages.map(async (page) => {
      const editor = new EditorPage(page);
      await editor.goto(docId);
      await editor.waitForSync();
    }),
  );
  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 2: rows + 1 });

  // Both type into a filled cell at once, in rows next to each other.
  // (Not the same cell: two first keystrokes into one empty paragraph at
  // once can lose text in y-tiptap, tables or not.)
  await Promise.all(
    pages.map((page, i) =>
      page.evaluate(
        ([row, word]) => {
          const editor = window.__tiptap_editor;
          let at = -1;
          editor?.state.doc.descendants((node, pos) => {
            // Into the cell filled in after the row's own.
            if (node.isText && node.text === row) at = pos + 2 + 4;
          });
          editor
            ?.chain()
            .focus()
            .setTextSelection(at)
            .insertContent(word)
            .run();
        },
        [`r${7 + i}`, `w${i}`],
      ),
    ),
  );
  await expect
    .poll(
      async () => (await pastTitle(pages[0])) === (await pastTitle(pages[1])),
      { timeout: 30_000 },
    )
    .toBe(true);
  const reader = await connect(docId);
  await expect
    .poll(() => reader.doc.getXmlFragment("default").toString(), {
      timeout: 30_000,
    })
    .toMatch(/w0.*w1|w1.*w0/);
  expect(tally(yRowWidths(reader))).toEqual({ 2: rows + 1 });
  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 2: rows + 1 });
  reader.provider.destroy();
  for (const context of contexts) await context.close();
});
