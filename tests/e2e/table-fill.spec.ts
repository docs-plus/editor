/**
 * Ragged tables, rows short of cells as a raw Yjs write leaves them (#415,
 * #423). prosemirror-tables' `fixTables` filled one with a step per short
 * row, on every remote change: 14 s per collaborator keystroke at 14,000
 * rows. A window's next edit then wrote the fill, over 1 MB there, past
 * the size cap (the editor went read-only), and two windows whose edits
 * crossed both wrote it.
 *
 * Now a window shows a ragged table as stored and fills one whose fill is
 * at most `TABLE_FILL_CLIENT_MAX_BYTES` (64 KiB) with its own edit there,
 * written with that edit. A larger one stays as stored, its layout locked
 * with a note, and Hocus fills it when the document next loads.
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

/** The caret into `page`'s cell holding `value`, after `offset` chars. */
const caretInText = (page: Page, value: string, offset: number) =>
  page.evaluate(
    ([v, o]) => {
      const editor = window.__tiptap_editor;
      let at = -1;
      editor?.state.doc.descendants((node, pos) => {
        if (at < 0 && node.isText && node.text === v) at = pos + Number(o);
      });
      if (at < 0) throw new Error(`no ${v}`);
      editor?.chain().focus().setTextSelection(at).run();
    },
    [value, offset] as const,
  );

/** The caret at the start of the empty paragraph below the table. */
const caretBelowTable = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    let at = -1;
    editor?.state.doc.forEach((node, offset) => {
      if (node.type.name === "table") at = offset + node.nodeSize + 1;
    });
    editor?.chain().focus().setTextSelection(at).run();
  });

/**
 * Two writable windows open on a new document; then a raw client inserts
 * a ragged table of `rows` short rows, which reaches both at once. Both
 * show it as stored, and neither writes a fill.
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

  for (const page of pages)
    expect(tally(await rowWidths(page))).toEqual({ 1: rows, 2: 1 });
  await pages[0].waitForTimeout(1000);
  expect(tally(yRowWidths(writer))).toEqual({ 1: rows, 2: 1 });

  const close = async () => {
    writer.provider.destroy();
    for (const context of contexts) await context.close();
  };
  return { docId, writer, pages, close };
}

test("14,000 short rows stay as stored and locked: typing in a cell and below it writes no fill, the window stays writable, and remote keystrokes land at once (#423)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { writer, pages, close } = await twoWindowsGetRaggedTable(
    browser,
    ROWS,
  );

  // Each window says why the table's layout can't change.
  for (const page of pages) {
    const note = page.locator(".tiptap .table-locked-note");
    await expect(note).toHaveCount(1);
    await expect(note).toHaveAttribute("role", "note");
    await expect(note).toHaveText(
      "This table is incomplete, so its layout can't be changed here.",
    );
  }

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

  // Typing in a cell and below the table: the keystrokes land, the
  // structure commands stay off, and no fill is written.
  const [page] = pages;
  await caretInText(page, "r5", 2);
  expect(
    await page.evaluate(() => window.__tiptap_editor?.can().addRowAfter()),
  ).toBe(false);
  await page.keyboard.type("x");
  await caretBelowTable(page);
  await page.keyboard.type("below");
  await expect
    .poll(() => writer.doc.getXmlFragment("default").toString(), {
      timeout: 30_000,
    })
    .toMatch(/r5x[\s\S]*below/);
  await pages[1].waitForFunction(
    () => window.__tiptap_editor?.state.doc.textContent.includes("below"),
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(1000);
  expect(tally(yRowWidths(writer))).toEqual({ 1: ROWS, 2: 1 });
  for (const p of pages) {
    expect(tally(await rowWidths(p))).toEqual({ 1: ROWS, 2: 1 });
    expect(await p.evaluate(() => window.__tiptap_editor?.isEditable)).toBe(
      true,
    );
  }
  expect(await pastTitle(pages[0])).toBe(await pastTitle(pages[1]));
  await close();
});

test("a short ragged table fills with a window's first edit in it, written with that edit, once", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rows = 40;
  const { docId, writer, pages, close } = await twoWindowsGetRaggedTable(
    browser,
    rows,
  );
  for (const page of pages)
    await expect(page.locator(".tiptap .table-locked-note")).toHaveCount(0);

  // The first window's keystroke in a cell fills the table, and Yjs gets
  // the fill with it; the second window shows it whole, as written.
  await caretInText(pages[0], "r7", 2);
  await pages[0].keyboard.type("A");
  await expect
    .poll(() => JSON.stringify(tally(yRowWidths(writer))), { timeout: 30_000 })
    .toBe(JSON.stringify({ 2: rows + 1 }));
  await expect
    .poll(async () => JSON.stringify(tally(await rowWidths(pages[1]))), {
      timeout: 30_000,
    })
    .toBe(JSON.stringify({ 2: rows + 1 }));

  // Then the second window types in a filled cell: nothing is added twice.
  await pages[1].evaluate(() => {
    const editor = window.__tiptap_editor;
    let at = -1;
    editor?.state.doc.descendants((node, pos) => {
      // Into the cell filled in after "r9".
      if (node.isText && node.text === "r9") at = pos + 2 + 4;
    });
    editor?.chain().focus().setTextSelection(at).insertContent("B").run();
  });
  await expect
    .poll(
      async () => (await pastTitle(pages[0])) === (await pastTitle(pages[1])),
      { timeout: 30_000 },
    )
    .toBe(true);
  expect(await pastTitle(pages[0])).toMatch(/r7A[\s\S]*"text":"B"/);
  const reader = await connect(docId);
  await expect
    .poll(() => JSON.stringify(tally(yRowWidths(reader))), { timeout: 30_000 })
    .toBe(JSON.stringify({ 2: rows + 1 }));
  reader.provider.destroy();
  await close();
});

test("Hocus fills a stored ragged table past the editor's share once on load, and two windows typing in its filled cells add no cell twice", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // 1,000 cells of fill: past the editor's 64 KiB.
  const rows = 1000;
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
  for (const page of pages) {
    expect(tally(await rowWidths(page))).toEqual({ 2: rows + 1 });
    await expect(page.locator(".tiptap .table-locked-note")).toHaveCount(0);
  }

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
