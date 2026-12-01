/**
 * The import sanitiser in a real browser (IM1; onboarding §4.7, §5.4
 * "Unit: sanitiser corpus"). DOMPurify can't be checked under happy-dom
 * (it keeps `<script>` there), so the corpus runs in Chromium: the module
 * is bundled with `Bun.build` and loaded into a blank page. No app server
 * is needed.
 */
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { budget } from "../helpers/time-budget";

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
  sanitize(html: string): string;
  blocks(html: string): string;
  cost(html: string): { items: number; maxAttributes: number };
  tooLarge(html: string): boolean;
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

test("a fragment at its caps parses in one task under 100 ms", async ({
  page,
}) => {
  await load(page);
  // The window's thread parses one fragment per task and yields between
  // them, so this is the longest task the splice runs. Each shape is built
  // to the caps (512 KiB, 16,000 tags and attributes, 256 attributes on
  // one element, 64 deep). Before the review fixes, tables (Tiptap's
  // per-cell colgroup query), nested formatting and formatting around
  // blocks took from 0.3 to 4.5 s here.
  const results = await page.evaluate(() => {
    const api = (window as unknown as { __import: Api }).__import;
    const fill = (unit: string, head = "", tail = "") => {
      const per = api.cost(unit).items;
      const room = 16_000 - api.cost(head).items;
      let body = unit.repeat(Math.floor(room / per));
      while (head.length + body.length + tail.length > 512 * 1024)
        body = body.slice(unit.length);
      return head + body + tail;
    };
    const attrs = Array.from({ length: 256 }, (_, i) => `a${i}=1`).join(" ");
    const marks = "<b><i><u><s><code><sub><sup>";
    const shapes: Record<string, string> = {
      rich: fill(
        '<p>Some text with <b>bold</b>, <i>italic</i> and a <a href="https://example.com">link</a>.</p>',
      ),
      inlineMarks: fill("<b>a</b><i>b</i><mark>c</mark>"),
      tables: fill("<table><tr><td>a</td><td><b>b</b></td></tr></table>"),
      oneTable: fill(
        "<tr><td>a</td><td><b>b</b></td></tr>",
        "<table>",
        "</table>",
      ),
      lists: fill("<ul><li>a<ul><li>b</li></ul></li></ul>"),
      breaks: fill("a<br>"),
      marksOverBlocks: fill("<p>x</p>", marks + "<b>".repeat(56)),
      deepQuotes: fill("<p>x</p>", "<blockquote>".repeat(63)),
      deepLists: fill("<p>x</p>", "<ul><li>".repeat(31)),
      // table, tbody, tr and td per level: 60 deep as parsed.
      deepTables: fill("<p>x</p>", "<table><td>".repeat(15)),
      attributes: fill(`<p ${attrs}>x</p>`),
      // 60 open formatting elements rebuilt in each of 320 paragraphs:
      // few tags, about 19,500 parsed elements.
      rebuilt: `<p>${Array.from({ length: 60 }, (_, i) => `<b a=${i}>`).join("")}x</p>${"<p>x</p>".repeat(320)}`,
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
  for (const [name, { tooLarge, worst }] of Object.entries(results)) {
    console.log(`htmlToBlocks ${name}: worst warm ${worst.toFixed(0)} ms`);
    expect(tooLarge, name).toBe(false);
    expect(worst, name).toBeLessThan(budget(100));
  }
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
    // each of 400 paragraphs: about 24,400 parsed elements.
    const rebuilt = `<p>${Array.from({ length: 60 }, (_, i) => `<b a=${i}>`).join("")}x</p>${"<p>x</p>".repeat(400)}`;
    const out: Record<
      string,
      { filtered: boolean; refused: boolean; ms: number }
    > = {};
    const all: [string, string][] = [
      ...Object.entries(shapes).map(([name, head]): [string, string] => [
        name,
        head + "<p>x</p>".repeat(2000),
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
  for (const [name, { filtered, refused, ms }] of Object.entries(results)) {
    console.log(`refused ${name}: ${ms.toFixed(0)} ms`);
    // The scan sees all but the rebuilt formatting, which only the
    // parser makes. The Kelvin elements aren't allowed, so the sanitiser
    // unwraps them and nothing is deep; the walk refuses the others.
    expect(filtered, `${name}: the worker's scan`).toBe(name !== "rebuilt");
    expect(refused, `${name}: the parsed-fragment walk`).toBe(
      name !== "kelvin",
    );
    expect(ms, name).toBeLessThan(budget(100));
  }
});
