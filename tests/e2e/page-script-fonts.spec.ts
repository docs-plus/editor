import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { type Look, lookMarker } from "./helpers/look";

/*
 * The Arabic-script and Hebrew fallback faces (preferences design §5.13
 * "Script fallbacks", languages design §5.2): each new style's stack lists
 * Vazirmatn and Noto Sans Hebrew (Default, Sans, Mono, Legible) or Noto
 * Naskh Arabic and Noto Serif Hebrew (Serif) ahead of its page font, so
 * they win over a system font's own Arabic or Hebrew (Arial on macOS). A
 * face is fetched only when such text renders, and `classic` keeps
 * today's stack.
 *
 * `PAGE_UI_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.PAGE_UI_SHOTS_DIR;
// With a ZWNJ (U+200C) in "می‌خواهم", as Persian writes it.
const PERSIAN = "سلام دنیا، این یک متن فارسی است و می\u200cخواهم بخوانم.";
const ARABIC = "مرحبا بالعالم، هذا نص عربي.";
const HEBREW = "שלום עולם, זה טקסט בעברית.";
const FILES = /vazirmatn|noto-naskh-arabic|noto-sans-hebrew|noto-serif-hebrew/;

async function open(
  page: Page,
  look: Look,
  { font, dark = false }: { font?: string; dark?: boolean } = {},
) {
  const fonts: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (/\.woff2(\?|$)/.test(url) && FILES.test(url)) fonts.push(url);
  });
  await page.addInitScript(
    ({ look, font, dark }) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("tinydocy-look", look);
      localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
      if (font)
        localStorage.setItem(
          "tinydocy-ui",
          JSON.stringify({
            v: 1,
            slots: { page: { last: { style: "default", font }, recent: [] } },
          }),
        );
    },
    { look: lookMarker(look), font, dark },
  );
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  return { editor, fonts };
}

async function fill(editor: EditorPage, lines: string[]) {
  await editor.setContent({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Scripts" }],
      },
      ...lines.map((text) => ({
        type: "paragraph",
        content: [{ type: "text", text }],
      })),
    ],
  });
}

/** The families `document.fonts` has loaded, unquoted. */
const loaded = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replace(/^"|"$/g, ""));
  });

test.describe("page script fallback fonts", () => {
  test("Latin text, even with a stray byte-order mark, fetches no script face", async ({
    page,
  }) => {
    const { editor, fonts } = await open(page, "new");
    // U+FEFF (ZWNBSP) is outside the Arabic range (#233 review).
    await fill(editor, ["Plain Latin text only.", "\uFEFFPasted with a BOM."]);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    expect(fonts).toEqual([]);
  });

  test("Default: Persian and Hebrew fetch Vazirmatn and Noto Sans Hebrew", async ({
    page,
  }) => {
    const { editor, fonts } = await open(page, "new");
    await fill(editor, [PERSIAN, HEBREW]);
    await expect
      .poll(() => fonts.map((url) => url.match(FILES)?.[0]).sort())
      .toEqual(["noto-sans-hebrew", "vazirmatn"]);
    expect(await loaded(page)).toEqual(
      expect.arrayContaining([
        "Vazirmatn Variable",
        "Noto Sans Hebrew Variable",
      ]),
    );
    // Quotes dropped: Gecko serializes a family name without them unless it
    // needs them, Chromium quotes every multi-word name.
    const family = await page
      .locator(".tiptap p")
      .first()
      .evaluate((p) => getComputedStyle(p).fontFamily.replaceAll('"', ""));
    expect(family).toBe(
      "Vazirmatn Variable, Noto Sans Hebrew Variable, Arial, Liberation Sans, Arimo, sans-serif",
    );
  });

  test("Serif: Arabic and Hebrew fetch the Noto serif faces", async ({
    page,
  }) => {
    const { editor, fonts } = await open(page, "new", { font: "serif" });
    await fill(editor, [ARABIC, HEBREW]);
    await expect
      .poll(() => fonts.map((url) => url.match(FILES)?.[0]).sort())
      .toEqual(["noto-naskh-arabic", "noto-serif-hebrew"]);
  });

  test("Sans: the script face wins over Inter's local Arial fallback", async ({
    page,
  }) => {
    const { editor, fonts } = await open(page, "new", { font: "sans" });
    await fill(editor, [PERSIAN]);
    await expect
      .poll(() => fonts.map((url) => url.match(FILES)?.[0]))
      .toEqual(["vazirmatn"]);
  });

  test("classic keeps today's stack and fetches nothing", async ({ page }) => {
    const { editor, fonts } = await open(page, "classic");
    await fill(editor, [PERSIAN, HEBREW]);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    expect(fonts).toEqual([]);
    const family = await page
      .locator(".tiptap p")
      .first()
      .evaluate((p) => getComputedStyle(p).fontFamily);
    expect(family).toBe("Arial, sans-serif");
  });

  test("a mixed line keeps the Latin line height", async ({ page }) => {
    const { editor } = await open(page, "new");
    await fill(editor, [
      "Latin only line",
      "Latin سلام می\u200cخواهم שלום עולם",
    ]);
    await expect
      .poll(() => loaded(page))
      .toEqual(
        expect.arrayContaining([
          "Vazirmatn Variable",
          "Noto Sans Hebrew Variable",
        ]),
      );
    const heights = await page
      .locator(".tiptap p")
      .evaluateAll((ps) => ps.map((p) => p.getBoundingClientRect().height));
    // Within a pixel: the faces' baselines match Arial's (§5.2 "Metrics").
    expect(Math.abs(heights[1] - heights[0])).toBeLessThanOrEqual(1);
  });

  test("design-review screenshots", async ({ browser }) => {
    test.skip(!SHOTS, "PAGE_UI_SHOTS_DIR is not set");
    test.setTimeout(120_000);
    for (const dark of [false, true])
      for (const width of [1280, 390])
        for (const font of ["default", "serif"]) {
          const context = await browser.newContext({
            viewport: { width, height: 844 },
            colorScheme: dark ? "dark" : "light",
            baseURL: test.info().project.use.baseURL,
            serviceWorkers: "block",
          });
          const page = await context.newPage();
          const { editor } = await open(page, "new", { font, dark });
          await fill(editor, [
            "Latin text beside the scripts.",
            PERSIAN,
            ARABIC,
            HEBREW,
            `Mixed: TinyDocy ${PERSIAN}`,
          ]);
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(300);
          await page.screenshot({
            path: `${SHOTS}/scripts-${font}-${dark ? "dark" : "light"}-${width}.png`,
          });
          await context.close();
        }
  });
});
