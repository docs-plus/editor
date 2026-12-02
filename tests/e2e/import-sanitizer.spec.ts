/**
 * The import sanitiser in a real browser (IM1; onboarding §4.7, §5.4
 * "Unit: sanitiser corpus"). DOMPurify can't be checked under happy-dom
 * (it keeps `<script>` there), so the corpus runs in Chromium: the module
 * is bundled with `Bun.build` and loaded into a blank page. No app server
 * is needed.
 */
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { CI_SLOWDOWN } from "../helpers/time-budget";

const ROOT = join(__dirname, "../..");

let bundle = "";

test.beforeAll(async () => {
  const entry = join(ROOT, "tests/e2e/helpers/import-sanitizer-entry.ts");
  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    tsconfig: join(ROOT, "tsconfig.json"),
  });
  if (!built.success) throw new Error(built.logs.join("\n"));
  bundle = await built.outputs[0].text();
});

type Api = {
  caps: {
    chars: number;
    items: number;
    attributes: number;
    depth: number;
    parsed: number;
  };
  sanitize(html: string): string;
  blocks(html: string): string;
  cost(html: string): { items: number; maxAttributes: number };
  tooLarge(html: string): boolean;
  slice(html: string): string[] | null;
  handOff(markdown: string): string[] | null;
};

async function load(page: Page) {
  await page.setContent("<!doctype html><title>sanitiser</title>");
  await page.addScriptTag({ content: bundle });
  // Anything that runs while sanitising would set this.
  await page.evaluate(() => {
    (window as unknown as { __ran: number }).__ran = 0;
  });
}

const CORPUS = [
  "<script>window.__ran = 1</script>",
  '<img src=x onerror="window.__ran = 2">',
  '<a href="javascript:window.__ran=3">j</a>',
  '<a href="data:text/html,<script>alert(1)</script>">d</a>',
  '<svg onload="window.__ran = 4"><circle/></svg>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<div style="background:url(https://track.example/p.gif)">css</div>',
  '<form action="https://evil.example"><input name=a></form>',
  '<object data="x.swf"></object><embed src="x.swf">',
  '<p onmouseover="alert(1)">hover</p>',
  "<style>body{background:url(https://track.example)}</style>",
  '<a href="file:///etc/passwd">f</a>',
  '<details open ontoggle="window.__ran = 5">x</details>',
  // mammoth's documented hazard: javascript: hyperlinks in a .docx.
  '<p><a href="JaVaScRiPt:alert(1)">word link</a></p>',
  // Review of #359: protocol-relative and plain http images, noscript and
  // namespace confusion.
  '<img src="//track.example/p.gif">',
  '<img src="http://track.example/p.gif">',
  '<noscript><p title="</noscript><img src=x onerror=window.__ran=6>"></p></noscript>',
  "<math><mtext><table><mglyph><style><img src=x onerror=window.__ran=7>",
  '<svg></p><style><a id="</style><img src=1 onerror=window.__ran=8>">',
  "<form><math><mtext></form><form><mglyph><style></math><img src onerror=window.__ran=9>",
];

const FORBIDDEN =
  /<script|<style|<svg|<math|<form|<object|<embed|<iframe|<details|\son\w+=|javascript:|data:text|url\(|file:/i;

test("no hostile markup survives the sanitiser, and nothing runs or loads", async ({
  page,
}) => {
  await load(page);
  // Nothing may be fetched while sanitising and parsing (the fragment
  // stays in DOMPurify's inert document).
  const fetched: string[] = [];
  await page.route("**/*", (route) => {
    fetched.push(route.request().url());
    return route.abort();
  });
  for (const html of CORPUS) {
    const clean = await page.evaluate(
      (input) =>
        (window as unknown as { __import: Api }).__import.sanitize(input),
      html,
    );
    expect(clean, html).not.toMatch(FORBIDDEN);
    const json = await page.evaluate(
      (input) =>
        (window as unknown as { __import: Api }).__import.blocks(input),
      html,
    );
    expect(json, html).not.toMatch(/javascript|onerror|onload|track\.example/i);
  }
  await page.waitForTimeout(100);
  expect(
    await page.evaluate(() => (window as unknown as { __ran: number }).__ran),
  ).toBe(0);
  expect(fetched).toEqual([]);
});

test("kept: formatting, web links, text-align and code languages; iframes become links", async ({
  page,
}) => {
  await load(page);
  const run = (fn: "sanitize" | "blocks", html: string) =>
    page.evaluate(
      ([name, input]) =>
        (window as unknown as { __import: Api }).__import[name](input),
      [fn, html] as const,
    );
  expect(
    await run(
      "sanitize",
      '<p style="color:red; text-align: CENTER" class="x">a</p><pre><code class="hljs language-js">x</code></pre>',
    ),
  ).toBe(
    '<p style="text-align: center">a</p><pre><code class="language-js">x</code></pre>',
  );
  expect(
    await run(
      "sanitize",
      '<iframe src="https://www.youtube.com/embed/x"></iframe>',
    ),
  ).toBe(
    '<p><a href="https://www.youtube.com/embed/x">https://www.youtube.com/embed/x</a></p>',
  );
  const blocks = JSON.parse(
    await run(
      "blocks",
      '<h2>Title</h2><p><strong>b</strong> <mark>hl</mark> <a href="https://ok.example">ok</a> <a href="mailto:a@b.example">mail</a></p><ul><li>one</li></ul><table><tr><td>cell</td></tr></table><p><img src="data:image/png;base64,iVBORw0KGgo="></p>',
    ),
  ) as { type: string }[];
  expect(blocks.map((block) => block.type)).toEqual([
    "heading",
    "paragraph",
    "bulletList",
    "table",
    "image",
  ]);
  // A source can't name the placeholder another image crosses under: the
  // prefix is random per call, so a guessed one stays a plain address.
  const guessed = JSON.parse(
    await run(
      "blocks",
      '<p><img src="data:image/png;base64,iVBORw0KGgo="></p><img src="https://tinydocy-import.invalid/0">',
    ),
  ) as { attrs?: { src?: string } }[];
  expect(guessed.map((block) => block.attrs?.src)).toEqual([
    "data:image/png;base64,iVBORw0KGgo=",
    "https://tinydocy-import.invalid/0",
  ]);
  // Word's inline images survive the parse for the image pipeline.
  expect(JSON.stringify(blocks.at(-1))).toContain("data:image/png;base64,");
  const text = JSON.stringify(blocks);
  expect(text).toContain("https://ok.example");
  expect(text).toContain("mailto:a@b.example");
  expect(text).toContain('"highlight"');
  expect(text).toContain('"bold"');
  // Cells get no width; formatting nested in itself and formatting around
  // blocks keep their marks; inline content at the top becomes a paragraph.
  expect(text).toContain('"colwidth":null');
  expect(text).not.toContain('"colwidth":[');
  const nested = JSON.parse(
    await run(
      "blocks",
      "<b><p>one</p><p><b><i><b>two</b></i></b></p></b>loose <i>text</i><li>item</li>",
    ),
    // Without the schema's default attributes.
    (key, value) => (key === "attrs" ? undefined : value),
  );
  expect(nested).toEqual([
    {
      type: "paragraph",
      content: [{ type: "text", text: "one", marks: [{ type: "bold" }] }],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "two",
          marks: [{ type: "bold" }, { type: "italic" }],
        },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "loose " },
        { type: "text", text: "text", marks: [{ type: "italic" }] },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "item" }] },
          ],
        },
      ],
    },
  ]);
});

test("the fragment cost never counts fewer tags or attributes than Chromium parses", async ({
  page,
}) => {
  await load(page);
  const misses = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    // Tag soup from the characters that move the tokenizer between states.
    const ALPHABET = ["a", "b", " ", "/", "=", '"', "'", ">", "<", "x", "\n"];
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const found: string[] = [];
    for (let n = 0; n < 3000; n += 1) {
      let html = "";
      const length = 4 + (next() % 40);
      for (let i = 0; i < length; i += 1)
        html += ALPHABET[next() % ALPHABET.length];
      const doc = new DOMParser().parseFromString(
        `<!doctype html><body>${html}`,
        "text/html",
      );
      const elements = [...doc.body.querySelectorAll("*")];
      const parsed =
        elements.length +
        elements.reduce((sum, el) => sum + el.attributes.length, 0);
      const most = Math.max(0, ...elements.map((el) => el.attributes.length));
      const cost = api.cost(html);
      if (cost.items < parsed || cost.maxAttributes < most) found.push(html);
    }
    return found;
  });
  expect(misses).toEqual([]);
});

/**
 * The longest task the splice may run. The caps hold every shape near
 * 20 ms on a developer machine, so 40 ms there catches drift. CI runners
 * parse these 6–7× slower (batch F: the rich shape took 330 ms there and
 * 50 ms here at the old caps), so on CI the bound is the 300 ms freeze
 * line itself, about twice the 140 ms the caps cost there.
 */
const ONE_TASK_MS = CI_SLOWDOWN > 1 ? 300 : 40;

/** Every shape's time in the failure message, so CI shows them all. */
function expectAllUnder(
  times: Record<string, number>,
  limit: number,
  what: string,
) {
  const report = Object.entries(times)
    .map(([name, ms]) => `${name} ${ms.toFixed(1)} ms`)
    .join(", ");
  console.log(`${what}: ${report}`);
  test.info().annotations.push({ type: what, description: report });
  const over = Object.entries(times)
    .filter(([, ms]) => ms >= limit)
    .map(([name]) => name);
  expect(over, `${what} over ${limit} ms: ${report}`).toEqual([]);
}

test("a fragment at its caps parses in one short task", async ({ page }) => {
  await load(page);
  // The window's thread parses one fragment per task and yields between
  // them, so this is the longest task the splice runs. Each shape is built
  // to the caps (characters, tags and attributes, attributes on one
  // element, depth, parsed elements). Before the review fixes, tables
  // (Tiptap's per-cell colgroup query), nested formatting and formatting
  // around blocks took from 0.3 to 4.5 s here.
  const results = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const { caps } = api;
    const fill = (unit: string, head = "", tail = "") => {
      const per = api.cost(unit).items;
      const room = caps.items - api.cost(head).items;
      let body = unit.repeat(Math.floor(room / per));
      while (head.length + body.length + tail.length > caps.chars)
        body = body.slice(unit.length);
      return head + body + tail;
    };
    const attrs = Array.from(
      { length: caps.attributes },
      (_, i) => `a${i}=1`,
    ).join(" ");
    const marks = "<b><i><u><s><code><sub><sup>";
    const levels = caps.depth - 1;
    // Open formatting rebuilt in each paragraph: 61 parsed elements each.
    const rebuilt = (paragraphs: number) =>
      `<p>${Array.from({ length: 60 }, (_, i) => `<b a=${i}>`).join("")}x</p>${"<p>x</p>".repeat(paragraphs)}`;
    const shapes: Record<string, string> = {
      rich: fill(
        '<p>Some text with <b>bold</b>, <i>italic</i> and a <a href="https://example.com">link</a>.</p>',
      ),
      text: `<p>${"word ".repeat(Math.floor((caps.chars - 8) / 5))}</p>`,
      inlineMarks: fill("<b>a</b><i>b</i><mark>c</mark>"),
      tables: fill("<table><tr><td>a</td><td><b>b</b></td></tr></table>"),
      oneTable: fill(
        "<tr><td>a</td><td><b>b</b></td></tr>",
        "<table>",
        "</table>",
      ),
      lists: fill("<ul><li>a<ul><li>b</li></ul></li></ul>"),
      breaks: fill("a<br>"),
      marksOverBlocks: fill(
        "<p>x</p>",
        marks + "<b>".repeat(levels - marks.split("<").length + 1),
      ),
      deepQuotes: fill("<p>x</p>", "<blockquote>".repeat(levels)),
      deepLists: fill("<p>x</p>", "<ul><li>".repeat(Math.floor(levels / 2))),
      // table, tbody, tr and td per level as parsed.
      deepTables: fill(
        "<p>x</p>",
        "<table><td>".repeat(Math.floor(levels / 4)),
      ),
      // The first of the tables a long Word table is sliced into (mammoth's
      // shape: a header row, a paragraph in every cell).
      tableSlice:
        api.slice(
          `<table><thead><tr><th><p>Name</p></th><th><p>Value</p></th></tr></thead><tbody>${"<tr><td><p>a</p></td><td><p><b>b</b></p></td></tr>".repeat(2000)}</tbody></table>`,
        )?.[0] ?? "",
      attributes: fill(`<p ${attrs}>x</p>`),
      rebuilt: rebuilt(Math.floor(caps.parsed / 61) - 2),
    };
    const out: Record<string, { tooLarge: boolean; worst: number }> = {};
    for (const [name, html] of Object.entries(shapes)) {
      const runs: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const start = performance.now();
        api.blocks(html);
        runs.push(performance.now() - start);
      }
      out[name] = {
        tooLarge: api.tooLarge(html),
        worst: Math.max(...runs.slice(1)),
      };
    }
    return out;
  });
  for (const [name, { tooLarge }] of Object.entries(results))
    expect(tooLarge, name).toBe(false);
  expectAllUnder(
    Object.fromEntries(
      Object.entries(results).map(([name, { worst }]) => [name, worst]),
    ),
    ONE_TASK_MS,
    "htmlToBlocks worst warm task at the caps",
  );
});

test("a 5,000-row table's slices each parse into one table, its header row first", async ({
  page,
}) => {
  await load(page);
  const result = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const rows = Array.from(
      { length: 5000 },
      (_, i) => `<tr><td><p>a${i}</p></td><td><p>b${i}</p></td></tr>`,
    ).join("");
    const slices =
      api.slice(
        `<table><thead><tr><th><p>Name</p></th><th><p>Value</p></th></tr></thead><tbody>${rows}</tbody></table>`,
      ) ?? [];
    type Node = { type: string; content?: Node[]; text?: string };
    const textOf = (node: Node): string =>
      node.text ?? (node.content ?? []).map(textOf).join("");
    let worst = 0;
    const tables = slices.map((html) => {
      const start = performance.now();
      const blocks = JSON.parse(api.blocks(html)) as Node[];
      worst = Math.max(worst, performance.now() - start);
      return blocks.map((block) => ({
        type: block.type,
        first: textOf(block.content?.[0] ?? { type: "x" }),
        header: block.content?.[0]?.content?.[0]?.type,
        bodyRows: (block.content?.length ?? 1) - 1,
      }));
    });
    return { tables, worst };
  });
  expect(result.tables.length).toBeGreaterThan(1);
  for (const blocks of result.tables) {
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "table",
      first: "NameValue",
      header: "tableHeader",
    });
  }
  expect(
    result.tables.reduce((sum, blocks) => sum + blocks[0].bodyRows, 0),
  ).toBe(5000);
  expectAllUnder(
    { tableSlice: result.worst },
    ONE_TASK_MS,
    "htmlToBlocks slowest slice of a 5,000-row table",
  );
});

test("a sliced table loses no text: stray text, loose cells and every row group", async ({
  page,
}) => {
  await load(page);
  const texts = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const rows = (n: number, from: number) =>
      Array.from(
        { length: n },
        (_, i) => `<tr><td><p>a${from + i}</p></td><td><p>b</p></td></tr>`,
      ).join("");
    // Text and a paragraph the parser fosters out of the table, loose
    // cells it wraps in a row (text between them fostered, a `<td/>`
    // that opens a cell), a rowspan at a tbody's end, a tfoot.
    const html = `<table>stray<tbody><p>loose</p>${rows(799, 0)}<tr><td rowspan="0"><p>a799</p></td></tr><td><p>cellA</p></td> junk <td><p>cellB</p></td><td/>selfCell<td><p>cellC</p></td></tbody><tbody>${rows(800, 800)}</tbody><tfoot>${rows(2, 1600)}</tfoot></table>`;
    const slices = api.slice(html) ?? [];
    type Node = { type: string; content?: Node[]; text?: string };
    const textOf = (node: Node): string[] =>
      node.text !== undefined
        ? [node.text]
        : (node.content ?? []).flatMap(textOf);
    return {
      slices: slices.length,
      text: slices.flatMap((part) =>
        (JSON.parse(api.blocks(part)) as Node[]).flatMap(textOf),
      ),
    };
  });
  expect(texts.slices).toBeGreaterThan(2);
  const text = texts.text.map((t) => t.trim()).filter((t) => t !== "b");
  expect(text.slice(0, 2)).toEqual(["stray", "loose"]);
  const numbered = text.filter((t) => /^a\d+$/.test(t));
  expect(numbered).toEqual(Array.from({ length: 1602 }, (_, i) => `a${i}`));
  // Every text exactly once: none dropped, none both fostered and kept.
  const named = [
    "stray",
    "loose",
    "junk",
    "cellA",
    "cellB",
    "selfCell",
    "cellC",
  ];
  for (const name of named)
    expect(
      text.filter((t) => t.includes(name)),
      name,
    ).toEqual([name]);
  expect(text).toHaveLength(1602 + named.length);
});

test("a long Markdown table with markup that never ends is refused, never parsed short", async ({
  page,
}) => {
  await load(page);
  const results = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const rows = (n: number, from: number) =>
      Array.from(
        { length: n },
        (_, i) => `<tr><td>a${from + i}</td><td>b</td></tr>`,
      ).join("\n");
    const long = (middle: string) =>
      `<table>\n${rows(1500, 0)}\n${middle}\n${rows(1500, 1500)}\n</table>\n`;
    const after = (open: string) =>
      `<table>\n${rows(3000, 0)}\n${open}\n</table>\n`;
    const files = {
      comment: after("<!-- todo"),
      textarea: after("<textarea>"),
      plaintext: after("<plaintext>"),
      strayEndTag: long('</tr x=">">'),
      endedComment: long("<!-- a <tr> note -->"),
    };
    type Node = { type: string; content?: Node[]; text?: string };
    const textOf = (node: Node): string[] =>
      node.text !== undefined
        ? [node.text]
        : (node.content ?? []).flatMap(textOf);
    return Object.fromEntries(
      Object.entries(files).map(([name, markdown]) => {
        const html = api.handOff(markdown);
        if (!html) return [name, "refused"];
        // Every fragment through the sanitiser and the schema parse.
        const cells = html.flatMap((fragment) =>
          (JSON.parse(api.blocks(fragment)) as Node[])
            .flatMap(textOf)
            .filter((text) => /^a\d+$/.test(text)),
        );
        const whole = cells.every((text, i) => text === `a${i}`);
        return [name, whole ? cells.length : `out of order: ${cells.length}`];
      }),
    );
  });
  // A clean refusal or all 3,000 rows: the review's files kept 1,834.
  expect(results).toEqual({
    comment: "refused",
    textarea: "refused",
    plaintext: "refused",
    strayEndTag: 3000,
    endedComment: 3000,
  });
});

test("markup that parses without a body (a leading frameset) is refused, never a crash", async ({
  page,
}) => {
  await load(page);
  const result = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    try {
      api.blocks("<frameset></frameset>text");
      return "parsed";
    } catch (error) {
      return (error as Error).message;
    }
  });
  expect(result).toBe("corrupt");
});

test("markup the worker's scan could miscount is refused before the schema parse, quickly", async ({
  page,
}) => {
  await load(page);
  // Each nests 511 deep in Chromium while hiding its depth from a naive
  // scan: an end tag inside a comment, a non-ASCII name that lowercases
  // to an ASCII one (U+212A Kelvin), and end tags inside bogus comments
  // and processing instructions (re-review of #359: 576–790 ms).
  const results = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const shapes: Record<string, string> = {
      comment: "<blockquote><!--</blockquote>-->".repeat(511),
      kelvin: "<div\u212A></divk>".repeat(511),
      bogusEnd: "<div></3 </div>>".repeat(511),
      instruction: "<div><?x </div>>".repeat(511),
    };
    // Few tags, but the parser rebuilds 60 open formatting elements in
    // each paragraph: past the parsed-element cap.
    const rebuilt = `<p>${Array.from({ length: 60 }, (_, i) => `<b a=${i}>`).join("")}x</p>${"<p>x</p>".repeat(Math.floor(api.caps.parsed / 61) + 20)}`;
    const out: Record<
      string,
      { filtered: boolean; refused: boolean; ms: number }
    > = {};
    const all: [string, string][] = [
      ...Object.entries(shapes).map(([name, head]): [string, string] => [
        name,
        head + "<p>x</p>".repeat(500),
      ]),
      ["rebuilt", rebuilt],
    ];
    for (const [name, html] of all) {
      const start = performance.now();
      let refused = false;
      try {
        api.blocks(html);
      } catch (error) {
        refused = (error as { code?: string }).code === "import_too_large";
      }
      out[name] = {
        filtered: api.tooLarge(html),
        refused,
        ms: performance.now() - start,
      };
    }
    return out;
  });
  for (const [name, { filtered, refused }] of Object.entries(results)) {
    // The scan sees all but the rebuilt formatting, which only the
    // parser makes. The Kelvin elements aren't allowed, so the sanitiser
    // unwraps them and nothing is deep; the walk refuses the others.
    expect(filtered, `${name}: the worker's scan`).toBe(name !== "rebuilt");
    expect(refused, `${name}: the parsed-fragment walk`).toBe(
      name !== "kelvin",
    );
  }
  expectAllUnder(
    Object.fromEntries(
      Object.entries(results).map(([name, { ms }]) => [name, ms]),
    ),
    ONE_TASK_MS,
    "htmlToBlocks on markup the scan could miscount",
  );
});
