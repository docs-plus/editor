/**
 * The Mermaid block's source pane (#508). The source is a code block's
 * `pre`, and the editor's code-block box (margin, padding, border, radius)
 * used to reach into it: open, the source was a second bordered box inside
 * the block; folded, an empty band of about 80 px stayed between the head
 * and the diagram. Real code blocks keep their box.
 */
import { expect, type Locator, test } from "@playwright/test";

import {
  mermaidDiagram as diagram,
  expectOneRowHead,
  expectTextAtStart,
  MERMAID_DOC,
  measureHead,
  openMermaidDoc,
} from "./helpers/mermaid";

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

/**
 * The folded head on a phone-width page (#515): "Mermaid source · 3 lines
 * hidden" used to wrap one word per line beside the actions' column, four
 * lines at 390 px. It is one row at every width now: the actions turn to
 * icons on a narrow head and the summary truncates with an ellipsis. A
 * desktop-width head is as it was: labelled actions, the whole summary.
 */
for (const look of ["new", "classic"] as const) {
  for (const dark of [false, true]) {
    test(`${look}, ${dark ? "dark" : "light"}: the folded head is one row at phone width, as before at desktop width`, async ({
      page,
      browserName,
    }) => {
      await openMermaidDoc(page, look, dark);
      const block = diagram(page);
      await block.hover();
      await block.getByRole("button", { name: "Hide source" }).click();
      await expect(block).toHaveAttribute("data-source", "folded");

      // Desktop width (1280): as on main, a 32 px row with the whole
      // summary at the head's start and the labelled actions, both ways.
      for (const rtl of [false, true]) {
        await page.evaluate(
          (dir) => document.documentElement.setAttribute("dir", dir),
          rtl ? "rtl" : "ltr",
        );
        const wide = await measureHead(block);
        expect(wide.head.height).toBeCloseTo(32, 0);
        expect(wide.summary.text).toBe("Mermaid source · 3 lines hidden");
        // The box is as wide as its text; clientWidth rounds it down.
        expect(wide.summary.textWidth).toBeLessThanOrEqual(
          wide.summary.clientWidth + 1,
        );
        expect(wide.summary.rect.height).toBeCloseTo(
          wide.summary.lineHeight,
          0,
        );
        expectTextAtStart(wide, rtl);
        expect(wide.actionLabels).toEqual(["Syntax", "Copy", "Show source"]);
        expect(wide.fold.height).toBe(22);
      }

      for (const rtl of [false, true]) {
        await page.evaluate(
          (dir) => document.documentElement.setAttribute("dir", dir),
          rtl ? "rtl" : "ltr",
        );
        for (const width of [390, 320]) {
          await page.setViewportSize({ width, height: 720 });
          await block.hover();
          const narrow = await measureHead(block);
          expect(narrow.head.height, `${width} px`).toBeCloseTo(32, 0);
          expect(narrow.actionLabels, `${width} px`).toEqual([]);
          expectOneRowHead(narrow, { rtl, minTarget: 24, browserName });
          // 320 px leaves the summary too little room: it truncates.
          if (width === 320) {
            expect(narrow.summary.textWidth).toBeGreaterThan(
              narrow.summary.clientWidth,
            );
          }
        }
        await page.setViewportSize({ width: 1280, height: 720 });
      }

      // The fold button keeps its shape and place when it toggles, so a
      // second click on the same spot folds it again.
      await page.evaluate(() =>
        document.documentElement.setAttribute("dir", "ltr"),
      );
      await page.setViewportSize({ width: 390, height: 720 });
      await block.hover();
      const foldedFold = (await measureHead(block)).fold.rect;
      await block.getByRole("button", { name: "Show source" }).click();
      await expect(block).toHaveAttribute("data-source", "open");
      const open = await measureHead(block);
      expect(open.actionLabels).toEqual([]);
      expect(open.fold.rect).toEqual(foldedFold);
      await block.getByRole("button", { name: "Hide source" }).click();
      await expect(block).toHaveAttribute("data-source", "folded");

      // The whole summary column unfolds, not only its text, as on main.
      await page.setViewportSize({ width: 1280, height: 720 });
      await block.hover();
      const wide1280 = await measureHead(block);
      expect(
        wide1280.actions.left - wide1280.summary.rect.right,
      ).toBeGreaterThan(20);
      await page.mouse.click(
        wide1280.actions.left - 8,
        wide1280.head.top + wide1280.head.height / 2,
      );
      await expect(block).toHaveAttribute("data-source", "open");
      await block.getByRole("button", { name: "Hide source" }).click();
      await expect(block).toHaveAttribute("data-source", "folded");

      // A quote whose stored direction differs from the page's lays its
      // head out in its own direction: the summary sits at that side.
      const source = MERMAID_DOC.content[1];
      for (const [pageDir, blockDir] of [
        ["rtl", "ltr"],
        ["ltr", "rtl"],
      ] as const) {
        await page.evaluate(
          ([pageDir, blockDir, source]) => {
            document.documentElement.setAttribute("dir", pageDir);
            window.__tiptap_editor?.commands.setContent({
              type: "doc",
              content: [
                {
                  type: "heading",
                  attrs: { level: 1 },
                  content: [{ type: "text", text: "Mermaid source" }],
                },
                {
                  type: "blockquote",
                  attrs: { dir: blockDir },
                  content: [source],
                },
              ],
            });
          },
          [pageDir, blockDir, source] as const,
        );
        const quoted = page.locator(
          `.tiptap blockquote[dir="${blockDir}"] .mermaid-diagram`,
        );
        await expect(
          quoted.locator(".mermaid-diagram__preview"),
        ).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
        if ((await quoted.getAttribute("data-source")) === "open") {
          await quoted.hover();
          await quoted.getByRole("button", { name: "Hide source" }).click();
        }
        await expect(quoted).toHaveAttribute("data-source", "folded");
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 720 });
          await quoted.hover();
          const nested = await measureHead(quoted);
          expect(
            nested.head.height,
            `${blockDir} in ${pageDir}, ${width} px`,
          ).toBeCloseTo(32, 0);
          expectTextAtStart(nested, blockDir === "rtl");
        }
      }
      await page.evaluate(() =>
        document.documentElement.setAttribute("dir", "ltr"),
      );
    });
  }
}
