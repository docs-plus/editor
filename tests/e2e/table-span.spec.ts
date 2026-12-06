/**
 * Huge table spans can't freeze the tab (#397). Before the clamp, pasting
 * `<td colspan="5000000">` held Chromium's main thread for 13 s: Tiptap's
 * table view drew 5,000,000 `<col>` elements and prosemirror-tables mapped
 * `width × height` entries. Spans are bounded (at most 1,000 columns,
 * rowspans to the last row, and for every table of one paste or one
 * document together at most 10,000 cells of fill and 250,000 map entries
 * added by spans, past each table's own allowance; `lib/table-span.ts`)
 * where cells are parsed (paste, Markdown and Word import) and, by
 * `TableSpanGuard`, when a document that already holds one opens or a
 * collaborator writes one through Yjs. Honest merged tables come back
 * unchanged. A table whose fill is past the editor's 64 KiB stays short,
 * its layout locked (#423, `table-fill.spec.ts`).
 */
import { join } from "node:path";

import { HocuspocusProvider } from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { withClientVersion } from "@/lib/schema-version";
import {
  FILL_ALLOWANCE_PER_ROW,
  TABLE_FILL_BUDGET as FILL_BUDGET,
  MAP_ALLOWANCE_PER_CELL,
  TABLE_SPAN_MAP_BUDGET as SPAN_MAP_BUDGET,
} from "@/lib/table-span";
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

type Table = {
  cells: number[][];
  cols: number;
  area: number;
  totalCols: number;
};

/**
 * Every cell's `[colspan, rowspan]`, the most `<col>` elements drawn for
 * one table and in all, and the largest table's map.
 */
const readTable = (page: Page) =>
  page.evaluate((): Table => {
    const cells: number[][] = [];
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (node.type.spec.tableRole?.endsWith("cell"))
        cells.push([node.attrs.colspan, node.attrs.rowspan]);
    });
    const groups = [...document.querySelectorAll(".tiptap colgroup")];
    const counts = groups.map((group) => group.children.length);
    const cols = Math.max(0, ...counts);
    const totalCols = counts.reduce((sum, n) => sum + n, 0);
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
    return { cells, cols, area, totalCols };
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

/** A colspan-1,000 cell above 9 one-cell rows: 8,991 cells of fill. */
const fillTable = (inner = "x") =>
  `<table><tr><td colspan="1000">${inner}</td></tr>${"<tr><td>y</td></tr>".repeat(9)}</table>`;

/**
 * The reviews' probes (#407): spans a per-cell clamp, then a per-table
 * bound, let through, the cells each pastes and its rows (each row may
 * fill one cell on its own: `FILL_ALLOWANCE_PER_ROW`).
 */
const SHAPES: [string, string, number, number][] = [
  [
    "a row of 100 cells with colspan 1,000",
    `<table><tr>${'<td colspan="1000">x</td>'.repeat(100)}</tr></table>`,
    100,
    1,
  ],
  [
    "a colspan-1,000 cell above 100 one-cell rows",
    `<table><tr><td colspan="1000">x</td></tr>${"<tr><td>y</td></tr>".repeat(100)}</table>`,
    101,
    101,
  ],
  [
    "colspan 1,000 × rowspan 5,000 over empty rows",
    `<table><tr><td colspan="1000" rowspan="5000">x</td></tr>${"<tr></tr>".repeat(5000)}</table>`,
    1,
    5001,
  ],
  ["100 fill tables", fillTable().repeat(100), 1000, 1000],
  [
    "15 fill tables in one table's cells",
    `<table><tr>${`<td>${fillTable()}</td>`.repeat(15)}</tr></table>`,
    15 + 150,
    1 + 150,
  ],
  [
    "15 fill tables nested in each other",
    Array.from({ length: 14 }).reduce<string>(
      (inner) => fillTable(inner),
      fillTable(),
    ),
    150,
    150,
  ],
];

for (const [name, html, sourceCells, rows] of SHAPES) {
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
    const { cells, cols } = await readTable(page);
    expect(cols).toBeLessThanOrEqual(1000);
    // At most the fill budget, plus each table's own allowance, is
    // filled (none here: each fill is past the editor's 64 KiB, #423).
    expect(cells.length).toBeLessThanOrEqual(
      sourceCells + FILL_BUDGET + FILL_ALLOWANCE_PER_ROW * rows,
    );
  });
}

test("a pasted ragged table past the editor's fill share lands as pasted, its layout locked (#423)", async ({
  page,
}) => {
  await openEditor(page);
  await page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
  await dispatchClipboardEvent(page, "paste", {
    "text/html": SHAPES[1][1],
    "text/plain": "x",
  });
  await expect(page.locator(".tiptap .table-locked-note")).toHaveCount(1);
  // As pasted (the colspan narrowed to the fill budget): 101 cells.
  expect((await readTable(page)).cells).toHaveLength(101);
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    let at = -1;
    editor?.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === "y") at = pos + 1;
    });
    editor?.chain().focus().setTextSelection(at).run();
  });
  await page.keyboard.type("z");
  expect(
    await page.evaluate(() => window.__tiptap_editor?.can().addColumnAfter()),
  ).toBe(false);
  expect((await readTable(page)).cells).toHaveLength(101);
});

test("300 one-row colspan-1,000 tables paste with at most the span map's `<col>`s", async ({
  page,
  browserName,
}) => {
  await openEditor(page);
  await page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
  const ms = await timeUntilTable(page, () =>
    dispatchClipboardEvent(page, "paste", {
      "text/html": '<table><tr><td colspan="1000">x</td></tr></table>'.repeat(
        300,
      ),
      "text/plain": "x",
    }),
  );
  // Gecko runs the paste about three times slower than Chromium (0.4 to
  // 0.5 s against 0.16 s on one machine): its handler takes 1.6 times as
  // long and it lays out the new tables at once (#431): twice the time.
  expect(ms).toBeLessThan(
    LANDS_WITHIN_MS * (browserName === "firefox" ? 2 : 1),
  );
  const { totalCols } = await readTable(page);
  // Unbounded: 300,000. Each table's one cell counts once, and may add
  // its own allowance.
  expect(totalCols).toBeLessThanOrEqual(
    300 + SPAN_MAP_BUDGET + MAP_ALLOWANCE_PER_CELL * 300,
  );
});

/**
 * A Gantt chart: months of 4 columns in the header and a merged 4-column
 * bar on every task row, so every row has a merge. The first bound cut
 * its last month (#407).
 */
function ganttHTML(rows: number, months: number): string {
  const days = 4 * months;
  const header = `<tr><td>Task</td>${'<td colspan="4">m</td>'.repeat(months)}</tr>`;
  const body = Array.from({ length: rows - 1 }, (_, r) => {
    const start = (r * 3) % (days - 3);
    return `<tr><td>t</td>${"<td></td>".repeat(start)}<td colspan="4">bar</td>${"<td></td>".repeat(days - start - 4)}</tr>`;
  }).join("");
  return `<table>${header}${body}</table>`;
}

/** Every cell's `[colspan, rowspan]` as `html` writes them. */
const writtenSpans = (html: string) =>
  [...html.matchAll(/<td( colspan="(\d+)")?>/g)].map((m) => [
    Number(m[2] ?? 1),
    1,
  ]);

test("an honest 200 × 53 Gantt chart pastes unchanged", async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
  const html = ganttHTML(200, 13);
  const ms = await timeUntilTable(page, () =>
    dispatchClipboardEvent(page, "paste", {
      "text/html": html,
      "text/plain": "x",
    }),
  );
  expect(ms).toBeLessThan(LANDS_WITHIN_MS);
  const { cells, cols } = await readTable(page);
  expect(cells).toEqual(writtenSpans(html));
  expect(cols).toBe(53);
});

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
      totalCols: 1000,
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
    const { cells, cols } = await readTable(page);
    // The fill budget and the table's own allowance (one cell per row).
    expect(cols).toBeLessThanOrEqual(101);
    expect(cells.length).toBeLessThanOrEqual(
      101 + FILL_BUDGET + FILL_ALLOWANCE_PER_ROW * 101,
    );
  });

  /** A table of rows of cells, each `[colspan, text]`. */
  const tableJSON = (rows: [number, string][][]): JSONContent => ({
    type: "table",
    content: rows.map((row) => ({
      type: "tableRow",
      content: row.map(([colspan, value]) => ({
        type: "tableCell",
        attrs: colspan > 1 ? { colspan } : {},
        content: [
          { type: "paragraph", content: value ? [text(value)] : undefined },
        ],
      })),
    })),
  });

  /** Opens a new document holding `blocks`, written by a raw client. */
  async function openStored(page: Page, ...blocks: JSONContent[]) {
    const docId = `test-span-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const writer = await connect(docId);
    Y.applyUpdate(
      writer.doc,
      Y.encodeStateAsUpdate(jsonToYDoc(docWith(...blocks))),
    );
    await push(writer);
    // The editor shows with its tables, so the open waits for them within
    // `timeUntilTable`'s 30 s rather than `goto`'s 10 s for `.tiptap`: 300
    // hostile tables above a sheet take about 9 s to show on a busy CI
    // runner, in every engine (#447).
    const editor = new EditorPage(page);
    const ms = await timeUntilTable(page, () =>
      editor.goto(docId, { waitForEditor: false }),
    );
    await editor.waitForSync();
    return { docId, ms };
  }

  test("a stored document of 50 fill tables opens within one budget", async ({
    page,
  }) => {
    const fill = tableJSON([
      [[1000, "x"]],
      ...Array.from({ length: 9 }, (): [number, string][] => [[1, "y"]]),
    ]);
    const { ms } = await openStored(
      page,
      ...Array.from({ length: 50 }, () => fill),
    );
    // Unbounded: 449,550 cells filled in, 4.8 s.
    expect(ms).toBeLessThan(budget(5000));
    const { cells, cols } = await readTable(page);
    expect(cols).toBeLessThanOrEqual(1000);
    expect(cells.length).toBeLessThanOrEqual(
      500 + FILL_BUDGET + FILL_ALLOWANCE_PER_ROW * 500,
    );
  });

  /**
   * The milliseconds each of `count` remote keystrokes in the title takes
   * to reach the page, written by a raw client to `docId`.
   */
  async function remoteKeystrokes(page: Page, docId: string, count = 3) {
    const writer = await connect(docId);
    const title = (writer.doc.getXmlFragment("default").get(0) as Y.XmlElement)
      .firstChild as Y.XmlText;
    const times: number[] = [];
    for (let i = 1; i <= count; i += 1) {
      const start = Date.now();
      title.insert(0, "a");
      await page.waitForFunction(
        (n) =>
          window.__tiptap_editor?.state.doc
            .child(0)
            .textContent.startsWith("a".repeat(n)),
        i,
        { polling: "raf", timeout: 30_000 },
      );
      times.push(Date.now() - start);
    }
    writer.provider.destroy();
    return times.sort((a, b) => a - b);
  }

  test("a stored table of 5,000 colspan-1,000 rows opens and takes remote changes at once", async ({
    page,
  }) => {
    // Every cell narrows. One step per cell took 3.1 s to open and 2.4 s
    // per remote keystroke: each change hands the table back raw.
    const rows = (colspan: number) =>
      tableJSON(
        Array.from({ length: 5000 }, (): [number, string][] => [[colspan, ""]]),
      );
    // Open includes the page load, which swings with the machine's load,
    // so it is measured against the same table without spans, opened in
    // the same run. The remote keystrokes are the sharp check.
    const baseline = await openStored(page, rows(1));
    const { docId, ms } = await openStored(page, rows(1000));
    expect(ms).toBeLessThan(baseline.ms + budget(1500));
    const { cols } = await readTable(page);
    expect(cols).toBeLessThan(1000);

    const times = await remoteKeystrokes(page, docId);
    console.info(
      `5,000 narrowed rows: open ${ms} ms (${baseline.ms} ms without spans), remote changes ${times.join(", ")} ms`,
    );
    expect(times[1]).toBeLessThan(budget(500));
    expect((await readTable(page)).cols).toBe(cols);
  });

  test("a narrowed table under a rowspan takes remote changes at once", async ({
    page,
  }) => {
    // A cell of colspan 999 with a rowspan over 14,000 one-cell rows, and
    // one more cell beside it, so nothing is filled in. It narrows, and a
    // new bounded table on each remote change made prosemirror-tables map
    // it again, quadratic in rows under a rowspan: 1.7 to 2 s per
    // keystroke at 19,500 rows.
    const height = 14_000;
    const table = tableJSON(
      Array.from({ length: height }, (_, r): [number, string][] =>
        r === 0
          ? [
              [999, "wide"],
              [1, "x"],
            ]
          : [[1, ""]],
      ),
    );
    const head = table.content?.[0]?.content?.[0];
    if (head) head.attrs = { ...head.attrs, rowspan: height };
    const { docId, ms } = await openStored(page, table);
    expect((await readTable(page)).cols).toBeLessThan(1000);

    const times = await remoteKeystrokes(page, docId);
    console.info(
      `${height} rows under a narrowed rowspan: open ${ms} ms, remote changes ${times.join(", ")} ms`,
    );
    expect(times[1]).toBeLessThan(budget(400));
  });

  /** One cell spanning `height` one-cell rows, beside an "x" cell. */
  function underLongRowspan(height: number) {
    const table = tableJSON(
      Array.from({ length: height }, (_, r): [number, string][] =>
        r === 0
          ? [
              [1, "tall"],
              [1, "x"],
            ]
          : [[1, ""]],
      ),
    );
    const head = table.content?.[0]?.content?.[0];
    if (head) head.attrs = { ...head.attrs, rowspan: height };
    return table;
  }

  test("a stored table under a long rowspan lays out at once", async ({
    page,
  }) => {
    // One cell spanning 14,000 one-cell rows. Gecko computed collapsed
    // borders in time quadratic in the span's length: 1.7 s on one
    // machine (5 s or more on CI) before the table first showed, where
    // Chromium takes 0.1 s (#431). The editor draws separated borders.
    const height = 14_000;
    await openStored(page, underLongRowspan(height));
    // The table's style and layout from scratch, as on first show: the
    // fastest of three, so a scheduler pause can't fail it. Rendered as it
    // is on screen: Chromium skips a block that only just returned under
    // `content-visibility: auto` until its next frame.
    const ms = await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>(
        ".tiptap .tableWrapper",
      );
      if (!wrapper) throw new Error("no table");
      wrapper.style.contentVisibility = "visible";
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i += 1) {
        wrapper.style.display = "none";
        void wrapper.offsetHeight;
        wrapper.style.display = "";
        const start = performance.now();
        void wrapper.offsetHeight;
        best = Math.min(best, performance.now() - start);
      }
      wrapper.style.contentVisibility = "";
      return best;
    });
    console.info(
      `${height} rows under one rowspan: layout ${Math.round(ms)} ms`,
    );
    expect(ms).toBeLessThan(budget(400));
  });

  test("an edit inside a table under a long rowspan lands at once", async ({
    page,
  }) => {
    // Every edit in a table makes a new table node, which prosemirror-tables
    // maps again. Its `findWidth` rescanned every earlier row for each row
    // once the table had a rowspan: about 1 s per keystroke at 14,000 rows,
    // in Chromium and Firefox alike (#431; patched to a running sum).
    const height = 14_000;
    await openStored(page, underLongRowspan(height));
    // The fastest of three typed letters, so a scheduler pause can't fail
    // it: each one's transaction, from dispatch to the view's update.
    const ms = await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i += 1) {
        let end = -1;
        editor.state.doc.descendants((node, pos) => {
          if (end < 0 && node.isText && node.text?.startsWith("x"))
            end = pos + node.nodeSize;
          return end < 0;
        });
        const start = performance.now();
        editor.commands.insertContentAt(end, "y");
        best = Math.min(best, performance.now() - start);
      }
      return best;
    });
    console.info(
      `${height} rows under one rowspan: an edit inside it ${Math.round(ms)} ms`,
    );
    expect(ms).toBeLessThan(budget(250));
    const cell = page.locator(".tiptap td", { hasText: "xyyy" });
    await expect(cell).toHaveCount(1);
  });

  test("an honest sheet below 300 hostile tables opens the same as when it was there first", async ({
    page,
  }) => {
    // 150 × 80, one merged pair per row: within its own allowance, so the
    // 300 tables above, which spend the span map budget, can't narrow it.
    const sheet = tableJSON(
      Array.from({ length: 150 }, (_, r) => {
        const at = r % 79;
        return [
          ...Array.from({ length: at }, (): [number, string] => [1, ""]),
          [2, "m"],
          ...Array.from({ length: 78 - at }, (): [number, string] => [1, ""]),
        ] as [number, string][];
      }),
    );
    const hostile = Array.from({ length: 300 }, () =>
      tableJSON([[[1000, "x"]]]),
    );
    const { docId } = await openStored(page, ...hostile, sheet);
    const expected = (sheet.content ?? []).flatMap((row) =>
      (row.content ?? []).map((cell) => [cell.attrs?.colspan ?? 1, 1]),
    );
    const lastTable = () =>
      page.evaluate(() => {
        const out: number[][] = [];
        const doc = window.__tiptap_editor?.state.doc;
        let last: typeof doc;
        doc?.forEach((node) => {
          if (node.type.name === "table") last = node;
        });
        last?.descendants((node) => {
          if (node.type.spec.tableRole?.endsWith("cell"))
            out.push([node.attrs.colspan, node.attrs.rowspan]);
        });
        return out;
      });
    expect(await lastTable()).toEqual(expected);

    // Its next keystroke writes the keystroke, not a narrowed sheet.
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.isEditable))
      .toBe(true);
    await page.evaluate(() =>
      window.__tiptap_editor?.commands.insertContentAt(1, "My "),
    );
    const reader = await connect(docId);
    await expect
      .poll(
        () => reader.doc.getXmlFragment("default").toString().includes("My "),
        { timeout: 10_000 },
      )
      .toBe(true);
    const sheetXml = (doc: Y.Doc) =>
      doc
        .getXmlFragment("default")
        .toArray()
        .filter((el) => (el as Y.XmlElement).nodeName === "table")
        .at(-1)
        ?.toString();
    const stored = sheetXml(reader.doc);
    reader.provider.destroy();
    expect(stored).toBe(sheetXml(jsonToYDoc(docWith(...hostile, sheet))));
  });

  test("a stored honest Gantt chart opens unchanged, and an edit leaves it in Yjs", async ({
    page,
  }) => {
    const days = 52;
    const rows: [number, string][][] = [
      [
        [1, "Task"],
        ...Array.from({ length: 13 }, (): [number, string] => [4, "m"]),
      ],
      ...Array.from({ length: 199 }, (_, r) => {
        const start = (r * 3) % (days - 3);
        const blank = (n: number) =>
          Array.from({ length: n }, (): [number, string] => [1, ""]);
        return [
          [1, "t"],
          ...blank(start),
          [4, "bar"],
          ...blank(days - start - 4),
        ] as [number, string][];
      }),
    ];
    const { docId } = await openStored(page, tableJSON(rows));
    const expected = rows.flat().map(([colspan]) => [colspan, 1]);
    const { cells, cols } = await readTable(page);
    expect(cells).toEqual(expected);
    expect(cols).toBe(53);

    // An edit in the title is saved; the table stays as it was.
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.isEditable))
      .toBe(true);
    await page.evaluate(() =>
      window.__tiptap_editor?.commands.insertContentAt(1, "My "),
    );
    const reader = await connect(docId);
    await expect
      .poll(
        () => reader.doc.getXmlFragment("default").toString().includes("My "),
        { timeout: 10_000 },
      )
      .toBe(true);
    const tableXml = (doc: Y.Doc) =>
      doc
        .getXmlFragment("default")
        .toString()
        .match(/<table>.*<\/table>/)?.[0];
    const stored = tableXml(reader.doc);
    reader.provider.destroy();
    expect(stored).toBe(tableXml(jsonToYDoc(docWith(tableJSON(rows)))));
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
      totalCols: 1000,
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
