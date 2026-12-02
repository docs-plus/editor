/**
 * Huge table spans can't freeze the tab (#397). Before the clamp, pasting
 * `<td colspan="5000000">` held Chromium's main thread for 13 s: Tiptap's
 * table view drew 5,000,000 `<col>` elements and prosemirror-tables mapped
 * `width × height` entries. Spans are bounded per table (at most 1,000
 * columns, rowspans to the last row, a map of at most 10,000 entries
 * beyond the table's own cells; `lib/table-span.ts`) where cells are
 * parsed (paste, Markdown and Word import) and, by `TableSpanGuard`, when
 * a document that already holds one opens or a collaborator writes one
 * through Yjs.
 */
import { join } from "node:path";

import { HocuspocusProvider } from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { withClientVersion } from "@/lib/schema-version";
import { docxFixture } from "@/tests/helpers/docx-fixture";
import { budget } from "@/tests/helpers/time-budget";

import { dispatchClipboardEvent } from "./helpers/clipboard-event";
import { EditorPage } from "./helpers/editor-page";

/** Same server the app under test uses (`make dev` default). */
const HOCUS_URL = process.env.E2E_HOCUS_URL ?? "ws://127.0.0.1:1234";
const ROOT = join(__dirname, "../..");
const HUGE = 5_000_000;
/** Generous: the clamped table takes about 15 ms; unclamped, 13 s. */
const LANDS_WITHIN_MS = budget(2000);

const text = (value: string): JSONContent => ({ type: "text", text: value });
const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Spans")] },
    ...blocks,
  ],
});

type Table = { cells: number[][]; cols: number; area: number };

/**
 * Every cell's `[colspan, rowspan]`, and the most `<col>` elements drawn
 * for one table.
 */
const readTable = (page: Page) =>
  page.evaluate((): Table => {
    const cells: number[][] = [];
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (node.type.spec.tableRole?.endsWith("cell"))
        cells.push([node.attrs.colspan, node.attrs.rowspan]);
    });
    const groups = [...document.querySelectorAll(".tiptap colgroup")];
    const cols = Math.max(0, ...groups.map((group) => group.children.length));
    // The largest table's map: its widest row's columns × its rows.
    let area = 0;
    for (const table of document.querySelectorAll(".tiptap table")) {
      let width = 0;
      for (const row of (table as HTMLTableElement).rows) {
        let w = 0;
        for (const cell of row.cells) w += cell.colSpan;
        width = Math.max(width, w);
      }
      area = Math.max(area, width * (table as HTMLTableElement).rows.length);
    }
    return { cells, cols, area };
  });

/** Runs `act` in the page; resolves with how long until a table showed. */
async function timeUntilTable(
  page: Page,
  act: () => Promise<unknown>,
): Promise<number> {
  const start = Date.now();
  await act();
  await page.waitForFunction(
    () => document.querySelector(".tiptap table td, .tiptap table th"),
    undefined,
    { timeout: 30_000 },
  );
  return Date.now() - start;
}

async function openEditor(page: Page, docId?: string): Promise<EditorPage> {
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  return editor;
}

test("a pasted huge colspan and rowspan land clamped, at once", async ({
  page,
}) => {
  await openEditor(page);
  await page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
  const ms = await timeUntilTable(page, () =>
    dispatchClipboardEvent(page, "paste", {
      "text/html": `<table><tr><th colspan="${HUGE}">h</th></tr><tr><td colspan="${HUGE}" rowspan="${HUGE}">x</td></tr></table>`,
      "text/plain": "h x",
    }),
  );
  expect(ms).toBeLessThan(LANDS_WITHIN_MS);
  const { cells, cols } = await readTable(page);
  expect(cells.map(([colspan]) => colspan)).toEqual([1000, 1000]);
  // The table plugin trims the rowspan to the table's rows.
  expect(cells.every(([, rowspan]) => rowspan <= 65534)).toBe(true);
  expect(cols).toBe(1000);
});

/** The review's probes (#407): spans a per-cell clamp let through. */
const SHAPES: [string, string][] = [
  [
    "a row of 100 cells with colspan 1,000",
    `<table><tr>${'<td colspan="1000">x</td>'.repeat(100)}</tr></table>`,
  ],
  [
    "a colspan-1,000 cell above 100 one-cell rows",
    `<table><tr><td colspan="1000">x</td></tr>${"<tr><td>y</td></tr>".repeat(100)}</table>`,
  ],
  [
    "colspan 1,000 × rowspan 5,000 over empty rows",
    `<table><tr><td colspan="1000" rowspan="5000">x</td></tr>${"<tr></tr>".repeat(5000)}</table>`,
  ],
];

for (const [name, html] of SHAPES) {
  test(`pasting ${name} lands as a bounded table, at once`, async ({
    page,
  }) => {
    await openEditor(page);
    await page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
    const ms = await timeUntilTable(page, () =>
      dispatchClipboardEvent(page, "paste", {
        "text/html": html,
        "text/plain": "x",
      }),
    );
    expect(ms).toBeLessThan(LANDS_WITHIN_MS);
    const { cells, cols, area } = await readTable(page);
    expect(cols).toBeLessThanOrEqual(1000);
    expect(area).toBeLessThanOrEqual(10_000);
    // `fixTables` filled the short rows out to at most the map's size.
    expect(cells.length).toBeLessThanOrEqual(10_000);
  });
}

test.describe("import", () => {
  let bundle = "";

  test.beforeAll(async () => {
    const built = await Bun.build({
      entrypoints: [join(ROOT, "tests/e2e/helpers/import-sanitizer-entry.ts")],
      target: "browser",
      format: "iife",
      minify: true,
      tsconfig: join(ROOT, "tsconfig.json"),
    });
    if (!built.success) throw new Error(built.logs.join("\n"));
    bundle = await built.outputs[0].text();
  });

  /** The import's renderer step (sanitise, schema parse) in Chromium. */
  async function blocksOf(page: Page, html: string): Promise<JSONContent[]> {
    await page.setContent("<!doctype html><title>import</title>");
    await page.addScriptTag({ content: bundle });
    const json = await page.evaluate(
      (html) =>
        (
          window as unknown as { __import: { blocks(h: string): string } }
        ).__import.blocks(html),
      html,
    );
    return JSON.parse(json) as JSONContent[];
  }

  async function htmlOf(name: string, bytes: Uint8Array): Promise<string> {
    const result = await convertDocumentAsync(name, bytes);
    if (!result.ok) throw new Error(result.failure);
    return result.draft.html.join("");
  }

  /** Each source's converted HTML, by the kind named in the test title. */
  const sources: [string, () => Promise<string>][] = [
    [
      "Markdown",
      () =>
        htmlOf(
          "Spans.md",
          new TextEncoder().encode(
            `# Spans\n\n<table><tr><td colspan="${HUGE}" rowspan="${HUGE}">x</td></tr></table>\n`,
          ),
        ),
    ],
    [
      "Word",
      () =>
        htmlOf(
          "Spans.docx",
          docxFixture({
            body: `<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="${HUGE}"/></w:tcPr><w:p><w:r><w:t>wide</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
          }),
        ),
    ],
  ];

  for (const [kind, source] of sources) {
    test(`a ${kind} table with a huge span imports clamped and opens at once`, async ({
      page,
    }) => {
      const html = await source();
      // The converter passes the span through; the parse clamps it.
      expect(html).toContain(`colspan="${HUGE}"`);
      const blocks = await blocksOf(page, html);
      const spans: unknown[] = [];
      JSON.stringify(blocks, (key, value) => {
        if (key === "colspan") spans.push(value);
        return value;
      });
      expect(spans).toContain(1000);
      expect(spans.every((span) => (span as number) <= 1000)).toBe(true);

      const editor = await openEditor(page);
      const ms = await timeUntilTable(page, () =>
        editor.setContent(docWith(...blocks)),
      );
      expect(ms).toBeLessThan(LANDS_WITHIN_MS + 200);
      expect((await readTable(page)).cols).toBe(1000);
    });
  }
});

test.describe("collaboration", () => {
  /** A raw client on the app's server, as any other client could be. */
  async function connect(name: string) {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: withClientVersion(HOCUS_URL),
      name,
      document: doc,
    });
    await new Promise<void>((resolve) =>
      provider.on("synced", () => resolve()),
    );
    return { doc, provider };
  }

  /** Sends `doc`'s whole state as `client`'s and waits for the server. */
  async function push(client: Awaited<ReturnType<typeof connect>>) {
    await expect
      .poll(() => client.provider.unsyncedChanges, { timeout: 10_000 })
      .toBe(0);
    client.provider.destroy();
  }

  const hugeTable = (): JSONContent => ({
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs: { colspan: HUGE },
            content: [{ type: "paragraph", content: [text("wide")] }],
          },
        ],
      },
    ],
  });

  test("a stored document with a huge span opens clamped", async ({ page }) => {
    const docId = `test-span-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const writer = await connect(docId);
    Y.applyUpdate(
      writer.doc,
      Y.encodeStateAsUpdate(jsonToYDoc(docWith(hugeTable()))),
    );
    await push(writer);

    const ms = await timeUntilTable(page, () => openEditor(page, docId));
    expect(ms).toBeLessThan(budget(5000));
    expect(await readTable(page)).toEqual({
      cells: [[1000, 1]],
      cols: 1000,
      area: 1000,
    });
  });

  test("a stored wide cell above short rows opens as a bounded table", async ({
    page,
  }) => {
    const docId = `test-span-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const writer = await connect(docId);
    const rows = [
      hugeTable().content?.[0] as JSONContent,
      ...Array.from({ length: 100 }, () => ({
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            content: [{ type: "paragraph", content: [text("y")] }],
          },
        ],
      })),
    ];
    Y.applyUpdate(
      writer.doc,
      Y.encodeStateAsUpdate(
        jsonToYDoc(docWith({ type: "table", content: rows })),
      ),
    );
    await push(writer);

    const ms = await timeUntilTable(page, () => openEditor(page, docId));
    expect(ms).toBeLessThan(budget(5000));
    const { cells, cols, area } = await readTable(page);
    expect(cols).toBeLessThanOrEqual(100);
    expect(area).toBeLessThanOrEqual(10_000);
    expect(cells.length).toBeLessThanOrEqual(10_000);
  });

  test("a collaborator's huge span arrives clamped", async ({ page }) => {
    const docId = `test-span-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await openEditor(page, docId);
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.isEditable))
      .toBe(true);

    const attacker = await connect(docId);
    const table = jsonToYDoc(docWith(hugeTable()))
      .getXmlFragment("default")
      .get(1) as Y.XmlElement;
    attacker.doc.getXmlFragment("default").push([table.clone()]);
    const ms = await timeUntilTable(page, () => push(attacker));
    expect(ms).toBeLessThan(budget(3000));
    expect(await readTable(page)).toEqual({
      cells: [[1000, 1]],
      cols: 1000,
      area: 1000,
    });
    // The page stays responsive.
    const tick = await page.evaluate(async () => {
      const start = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return performance.now() - start;
    });
    expect(tick).toBeLessThan(budget(500));
  });
});
