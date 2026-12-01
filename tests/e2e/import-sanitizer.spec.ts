/**
 * The import sanitiser in a real browser (IM1; onboarding §4.7, §5.4
 * "Unit: sanitiser corpus"). DOMPurify can't be checked under happy-dom
 * (it keeps `<script>` there), so the corpus runs in Chromium: the module
 * is bundled with `Bun.build` and loaded into a blank page. No app server
 * is needed.
 */
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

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
];

const FORBIDDEN =
  /<script|<style|<svg|<math|<form|<object|<embed|<iframe|<details|\son\w+=|javascript:|data:text|url\(|file:/i;

test("no hostile markup survives the sanitiser, and nothing runs", async ({
  page,
}) => {
  await load(page);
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
});

test("kept: formatting, web links, text-align and code languages; iframes become links", async ({
  page,
}) => {
  await load(page);
  const run = (fn: keyof Api, html: string) =>
    page.evaluate(
      ([name, input]) =>
        (window as unknown as { __import: Api }).__import[name as keyof Api](
          input,
        ),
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
      '<h2>Title</h2><p><strong>b</strong> <mark>hl</mark> <a href="https://ok.example">ok</a> <a href="mailto:a@b.example">mail</a></p><ul><li>one</li></ul><table><tr><td>cell</td></tr></table>',
    ),
  ) as { type: string }[];
  expect(blocks.map((block) => block.type)).toEqual([
    "heading",
    "paragraph",
    "bulletList",
    "table",
  ]);
  const text = JSON.stringify(blocks);
  expect(text).toContain("https://ok.example");
  expect(text).toContain("mailto:a@b.example");
  expect(text).toContain('"highlight"');
  expect(text).toContain('"bold"');
});
