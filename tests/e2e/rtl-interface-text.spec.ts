import { expect, type Locator, type Page, test } from "@playwright/test";

import { LAZY_CHUNK_TIMEOUT_MS } from "./helpers/lazy-chunk";
import { paletteFocus } from "./helpers/palette";
import { openStringsDoc } from "./helpers/ui-strings";

/**
 * English interface text in a right-to-left interface (#468, languages
 * design §4.6). Until a string is translated it stays English, and with
 * `dir="rtl"` around it, the neutral characters at the end of a Latin run
 * ("…", ".") took the surrounding direction: "…Page", ".Already the last
 * block". Each label, reason, hint and placeholder is now its own bidi
 * isolate, so its punctuation stays at the visual end of its words, while
 * the text still starts at the interface's start and translated text
 * still reads right to left.
 *
 * The page runs in English with `<html dir="rtl">`, as an RTL interface
 * shows a string it has no translation for.
 */

/**
 * Text under `root` whose trailing punctuation sits before the last letter
 * of its Latin words, that is, on the wrong side, as "text  <tag>" rows.
 * Skips the document and text with bidi controls (`ar-XB`'s overrides).
 */
function misplacedPunctuation(root: Locator): Promise<string[]> {
  return root.evaluate((element) => {
    const rows: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const parent = text.parentElement;
      if (!parent || parent.closest(".tiptap, .sr-only")) continue;
      if (/[\u202A-\u202E\u2066-\u2069]/.test(text.data)) continue;
      const match = /\p{Script=Latin}([^\p{L}\p{N}\s]+)\s*$/u.exec(text.data);
      if (!match) continue;
      const range = (from: number, to: number) => {
        const r = document.createRange();
        r.setStart(text, from);
        r.setEnd(text, to);
        return r.getBoundingClientRect();
      };
      const letter = range(match.index, match.index + 1);
      const end = match.index + 1 + match[1].length;
      const punctuation = range(match.index + 1, end);
      if (!letter.width || !punctuation.width) continue;
      if (punctuation.right <= letter.left + 1) {
        rows.push(`${text.data.trim()}  <${parent.tagName.toLowerCase()}>`);
      }
    }
    return rows;
  });
}

/** Where the "…" of `label` sits against its word, within `root`. */
function ellipsisSide(root: Locator, label: string) {
  return root.evaluate((element, needle) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const at = text.data.indexOf(`${needle}…`);
      if (at < 0) continue;
      const dots = at + needle.length;
      const rect = (from: number, to: number) => {
        const r = document.createRange();
        r.setStart(text, from);
        r.setEnd(text, to);
        return r.getBoundingClientRect();
      };
      const word = rect(at, dots);
      const ellipsis = rect(dots, dots + 1);
      if (ellipsis.left >= word.right - 1) return "right";
      if (ellipsis.right <= word.left + 1) return "left";
      return "inside";
    }
    return "missing";
  }, label);
}

async function openRtl(page: Page) {
  await openStringsDoc(page);
  await page.evaluate(() => {
    document.documentElement.setAttribute("dir", "rtl");
  });
}

const caretAtEnd = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    editor
      .chain()
      .focus()
      .setTextSelection(editor.state.doc.content.size - 1)
      .run();
  });

async function openMoreMenu(page: Page): Promise<Locator> {
  await caretAtEnd(page);
  await page
    .locator('[data-toolbar-group="more"] [aria-haspopup="menu"]')
    .click();
  const menu = page.locator('[role="menu"]').first();
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("dir", "rtl");
  // The caret on the last block: Move block down is unavailable, with why.
  await expect(menu.getByText("Already the last block.")).toBeVisible();
  await menu.evaluate((el) =>
    Promise.all(el.getAnimations().map((animation) => animation.finished)),
  );
  return menu;
}

test.describe("English interface text in RTL", () => {
  test("⋯ labels and reasons keep their punctuation at their end", async ({
    page,
  }) => {
    await openRtl(page);
    const menu = await openMoreMenu(page);
    expect(await ellipsisSide(menu, "Page")).toBe("right");
    expect(await ellipsisSide(menu, "All actions")).toBe("right");
    expect(await misplacedPunctuation(menu)).toEqual([]);

    // Still laid out right to left: each label starts at the row's right.
    const pageItem = menu.getByRole("menuitem", { name: "Page…" });
    const pageEdge = await pageItem.evaluate((item) => {
      const label = item.querySelector("bdi");
      if (!label) throw new Error("no isolate");
      return (
        item.getBoundingClientRect().right - label.getBoundingClientRect().right
      );
    });
    expect(pageEdge).toBeLessThan(40);
  });

  test("a translated label still reads right to left", async ({ page }) => {
    await openRtl(page);
    const menu = await openMoreMenu(page);
    // As a catalog would give it: Arabic, with its own "…".
    await menu.getByRole("menuitem", { name: "Page…" }).evaluate((item) => {
      const label = item.querySelector("bdi");
      if (!label) throw new Error("no isolate");
      label.textContent = "الصفحة…";
    });
    expect(await ellipsisSide(menu, "الصفحة")).toBe("left");
  });

  test("the palette, its hint and Recently closed keep their punctuation", async ({
    page,
    browserName,
  }) => {
    await openRtl(page);
    await caretAtEnd(page);
    await page.keyboard.press("Alt+Slash");
    const palette = page.locator("[data-command-palette]");
    await expect(palette).toBeVisible(paletteFocus);
    expect(await misplacedPunctuation(palette)).toEqual([]);
    // "Search actions…": the hint sets its own direction, at the right.
    // Gecko ignores `unicode-bidi` on a placeholder (the hint stays as
    // before there).
    if (browserName !== "firefox") {
      const hint = await palette.locator("input").evaluate((input) => {
        const style = getComputedStyle(input, "::placeholder");
        return [style.unicodeBidi, style.textAlign];
      });
      expect(hint).toEqual(["plaintext", "right"]);
    }
    await page.keyboard.press("Escape");

    await page.locator(".tab-bar-recently-closed").click();
    const recent = page.locator('[role="menu"]').first();
    // The menu is its own chunk, fetched on this first open.
    await expect(recent).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    expect(await misplacedPunctuation(recent)).toEqual([]);
  });

  test("the editor's placeholder is its own isolate", async ({ page }) => {
    await openRtl(page);
    await caretAtEnd(page);
    const empty = page.locator(".tiptap p.is-empty[data-placeholder]").last();
    await expect(empty).toBeVisible();
    const content = await empty.evaluate(
      (node) => getComputedStyle(node, "::before").content,
    );
    // FSI … PDI around the hint, so it takes its own direction. Chromium
    // serialises one string, Gecko the three parts.
    expect(content.replace(/"\s+"/g, "")).toContain(
      '"\u2068Type / for blocks\u2069"',
    );
    // The alternative text keeps the marks out of the accessibility tree.
    const aria = await empty.ariaSnapshot();
    expect(aria).toContain("Type / for blocks");
    expect(aria).not.toMatch(/[\u2066-\u2069]/);
  });

  test("My documents' first run keeps its punctuation", async ({ page }) => {
    await page.goto("/library");
    const firstRun = page.locator(".lw-first-run");
    await expect(firstRun).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => {
      document.documentElement.setAttribute("dir", "rtl");
    });
    expect(await misplacedPunctuation(firstRun)).toEqual([]);
    expect(await ellipsisSide(firstRun, "Import")).toBe("right");
  });
});
