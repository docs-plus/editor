/**
 * The Mermaid block's source pane (#508). The source is a code block's
 * `pre`, and the editor's code-block box (margin, padding, border, radius)
 * used to reach into it: open, the source was a second bordered box inside
 * the block; folded, an empty band of about 80 px stayed between the head
 * and the diagram. Real code blocks keep their box.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "./helpers/a11y";
import { type Look, lookMarker } from "./helpers/look";

const text = (value: string) => [{ type: "text", text: value }];

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: text("Mermaid source") },
    {
      type: "codeBlock",
      attrs: { language: "mermaid" },
      content: text("flowchart LR\n  A --> B\n  B --> C"),
    },
    {
      type: "codeBlock",
      attrs: { language: "javascript" },
      content: text("const total = 1 + 2;"),
    },
    { type: "paragraph" },
  ],
};

const diagram = (page: Page) => page.locator(".tiptap .mermaid-diagram");

async function openMermaidDoc(page: Page, look: Look, dark: boolean) {
  await page.addInitScript(
    ({ marker, theme }) => {
      localStorage.setItem("tinydocy-look", marker);
      localStorage.setItem("tinydocy-theme", theme);
    },
    { marker: lookMarker(look), theme: dark ? "dark" : "light" },
  );
  const editorPage = await openToolbarTestDoc(page);
  await expect(page.locator("html")).toHaveClass(
    dark ? /\bdark\b/ : /^(?!.*\bdark\b)/,
  );
  await editorPage.setContent(DOC);
  await expect(
    diagram(page).locator(".mermaid-diagram__preview"),
  ).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
}

/** Rects and the box properties of the head, source pane and preview. */
function measure(block: Locator) {
  return block.evaluate((root) => {
    const rect = (selector: string) => {
      const el = root.querySelector(selector);
      if (!el) throw new Error(`missing ${selector}`);
      return el.getBoundingClientRect();
    };
    const pre = root.querySelector(".mermaid-diagram__source > pre");
    if (!pre) throw new Error("missing source pre");
    const style = getComputedStyle(pre);
    const head = rect(".mermaid-diagram__head");
    const source = rect(".mermaid-diagram__source");
    const preview = rect(".mermaid-diagram__preview");
    const preRect = pre.getBoundingClientRect();
    // Every bordered element between the block and the source text.
    const bordered = [pre, ...pre.querySelectorAll("*")].filter((el) => {
      const s = getComputedStyle(el);
      return [s.borderTopWidth, s.borderBottomWidth].some(
        (width) => Number.parseFloat(width) > 0,
      );
    }).length;
    return {
      gap: preview.top - head.bottom,
      sourceHeight: source.height,
      preInset: {
        top: preRect.top - source.top,
        left: preRect.left - source.left,
        right: source.right - preRect.right,
      },
      preMargin: style.marginTop,
      preRadius: style.borderTopLeftRadius,
      bordered,
    };
  });
}

for (const look of ["new", "classic"] as const) {
  for (const dark of [false, true]) {
    test(`${look}, ${dark ? "dark" : "light"}: the source pane is the block's own, open and folded`, async ({
      page,
    }) => {
      await openMermaidDoc(page, look, dark);
      const block = diagram(page);

      // Open: the source fills the pane flush, with no border of its own.
      const open = await measure(block);
      expect(open.bordered).toBe(0);
      expect(open.preMargin).toBe("0px");
      expect(open.preRadius).toBe("0px");
      expect(open.preInset).toEqual({ top: 0, left: 0, right: 0 });
      expect(open.sourceHeight).toBeGreaterThan(40);

      // Folded: the head sits on the diagram. The head's actions show
      // while the pointer is over the block.
      await block.hover();
      await block.getByRole("button", { name: "Hide source" }).click();
      await expect(block).toHaveAttribute("data-source", "folded");
      await expect
        .poll(async () => (await measure(block)).gap, { timeout: 2_000 })
        .toBeLessThanOrEqual(1);
      expect((await measure(block)).sourceHeight).toBeLessThanOrEqual(1);

      // And it opens again.
      await block.hover();
      await block.getByRole("button", { name: "Show source" }).click();
      await expect
        .poll(async () => (await measure(block)).sourceHeight)
        .toBeCloseTo(open.sourceHeight, 0);

      // A real code block keeps its box.
      const codeBlock = page.locator(".tiptap > pre").first();
      const box = await codeBlock.evaluate((pre) => {
        const s = getComputedStyle(pre);
        return {
          border: Number.parseFloat(s.borderTopWidth),
          margin: Number.parseFloat(s.marginTop),
          padding: Number.parseFloat(s.paddingTop),
        };
      });
      expect(box.border).toBe(1);
      expect(box.margin).toBeGreaterThan(0);
      expect(box.padding).toBeGreaterThan(0);
    });
  }
}

test("the head's Syntax and Copy controls still work", async ({ page }) => {
  await openMermaidDoc(page, "new", false);
  const block = diagram(page);

  // Record what Copy writes and what Syntax opens (a new tab), instead of
  // reading the system clipboard or loading an outside page.
  await page.evaluate(() => {
    const w = window as Window & { __copied?: string[]; __opened?: string[] };
    w.__copied = [];
    w.__opened = [];
    navigator.clipboard.writeText = async (value: string) => {
      w.__copied?.push(value);
    };
    window.open = (url?: string | URL) => {
      w.__opened?.push(String(url));
      return null;
    };
  });
  const recorded = () =>
    page.evaluate(() => {
      const w = window as Window & { __copied?: string[]; __opened?: string[] };
      return { copied: w.__copied, opened: w.__opened };
    });

  // The actions show while the pointer is over the block.
  await block.hover();
  const copy = block.locator(".mermaid-diagram__copy");
  await copy.click();
  await expect(copy).toHaveAttribute("data-copied", /.*/);
  expect((await recorded()).copied).toEqual([
    expect.stringContaining("A --> B"),
  ]);

  await block.getByRole("button", { name: /Mermaid syntax guide/ }).click();
  expect((await recorded()).opened).toEqual([expect.stringMatching(/mermaid/)]);
});
