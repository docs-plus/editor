import { expect, type Locator, type Page } from "@playwright/test";

import { openToolbarTestDoc } from "./a11y";
import { type Look, lookMarker } from "./look";

const text = (value: string) => [{ type: "text", text: value }];

/** A title, a three-line Mermaid block, a JavaScript block and a paragraph. */
export const MERMAID_DOC = {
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

export const mermaidDiagram = (page: Page) =>
  page.locator(".tiptap .mermaid-diagram");

/** Opens `MERMAID_DOC` in `look` and theme and waits for the drawing. */
export async function openMermaidDoc(page: Page, look: Look, dark: boolean) {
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
  await editorPage.setContent(MERMAID_DOC);
  await expect(
    mermaidDiagram(page).locator(".mermaid-diagram__preview"),
  ).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
}

/**
 * The head's layout (#515): its row, the folded summary's line and
 * truncation, and where the fold button is and whether a tap there
 * reaches it. Rects are rounded to 0.1 px.
 */
export function measureHead(block: Locator) {
  return block.evaluate((root) => {
    const pick = (selector: string) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`missing ${selector}`);
      return el;
    };
    const round = (n: number) => Math.round(n * 10) / 10;
    const box = (r: DOMRect) => ({
      left: round(r.left),
      right: round(r.right),
      top: round(r.top),
      bottom: round(r.bottom),
      width: round(r.width),
      height: round(r.height),
    });
    const head = pick(".mermaid-diagram__head");
    const summary = pick(".mermaid-diagram__summary");
    const actions = pick(".mermaid-diagram__actions");
    const fold = pick(".mermaid-diagram__fold");
    const headStyle = getComputedStyle(head);
    const summaryStyle = getComputedStyle(summary);
    const textNode = summary.firstChild;
    if (!(textNode instanceof Text)) throw new Error("summary has no text");
    const glyph = (at: number) => {
      const range = document.createRange();
      range.setStart(textNode, at);
      range.setEnd(textNode, at + 1);
      return range.getBoundingClientRect();
    };
    const whole = document.createRange();
    whole.selectNodeContents(textNode);
    const summaryRect = summary.getBoundingClientRect();
    const actionsRect = actions.getBoundingClientRect();
    const foldRect = fold.getBoundingClientRect();
    const first = glyph(0);
    const hit = document.elementFromPoint(
      foldRect.left + foldRect.width / 2,
      foldRect.top + foldRect.height / 2,
    );
    return {
      head: box(head.getBoundingClientRect()),
      // One row: the head is its own minimum or its tallest item plus padding.
      rowHeight: round(
        Math.max(
          Number.parseFloat(headStyle.minHeight) || 0,
          actionsRect.height +
            Number.parseFloat(headStyle.paddingTop) +
            Number.parseFloat(headStyle.paddingBottom),
        ),
      ),
      summary: {
        rect: box(summaryRect),
        text: summary.textContent,
        lineHeight: Number.parseFloat(summaryStyle.lineHeight),
        whiteSpace: summaryStyle.whiteSpace,
        textOverflow: summaryStyle.textOverflow,
        overflowX: summaryStyle.overflowX,
        // The text's laid-out box, wider than the summary's when truncated.
        textRect: box(whole.getBoundingClientRect()),
        textWidth: round(whole.getBoundingClientRect().width),
        clientWidth: summary.clientWidth,
        // The first letter lies inside the box: it starts with its first word.
        startsVisible:
          first.left >= summaryRect.left - 0.5 &&
          first.right <= summaryRect.right + 0.5,
      },
      actions: box(actionsRect),
      actionLabels: [...actions.querySelectorAll(".mermaid-diagram__text")]
        .filter((el) => getComputedStyle(el).display !== "none")
        .map((el) => el.textContent),
      fold: {
        rect: box(foldRect),
        // Layout size: a just-tapped button may still be `:active`, which
        // the package draws at 96 %.
        width: fold.offsetWidth,
        height: fold.offsetHeight,
        name: fold.getAttribute("aria-label"),
        reachable: hit instanceof Node && fold.contains(hit),
      },
      viewportWidth: document.documentElement.clientWidth,
    };
  });
}

export type HeadLayout = Awaited<ReturnType<typeof measureHead>>;

/**
 * The folded head is one row: the summary is one line beside the actions,
 * truncated with an ellipsis (whole letters, from its first word) when it
 * does not fit, and the fold button sits whole inside the head and the
 * viewport, `minTarget` px or more each way, reachable where it is drawn.
 */
export function expectOneRowHead(
  layout: HeadLayout,
  {
    rtl,
    minTarget,
    browserName = "chromium",
  }: { rtl: boolean; minTarget: number; browserName?: string },
) {
  const { head, summary, actions, fold } = layout;
  expect(head.height).toBeCloseTo(layout.rowHeight, 0);
  expect(summary.rect.height).toBeCloseTo(summary.lineHeight, 0);
  expect(summary.startsVisible).toBe(true);
  // Beside the actions, never under them, its text at the head's start.
  if (rtl) {
    expect(summary.rect.left).toBeGreaterThanOrEqual(actions.right - 0.5);
  } else {
    expect(summary.rect.right).toBeLessThanOrEqual(actions.left + 0.5);
  }
  expectTextAtStart(layout, rtl);
  // Layout first, so a failure shows the wrap rather than the style.
  expect(summary.whiteSpace).toBe("nowrap");
  // Firefox needs the two-value form to draw it at the overflowing end.
  expect(summary.textOverflow).toBe(
    browserName === "firefox" ? "ellipsis ellipsis" : "ellipsis",
  );
  expect(summary.overflowX).toBe("hidden");
  expect(fold.name).toBe("Show source");
  expect(fold.reachable).toBe(true);
  expect(fold.width).toBeGreaterThanOrEqual(minTarget);
  expect(fold.height).toBeGreaterThanOrEqual(minTarget);
  expect(fold.rect.left).toBeGreaterThanOrEqual(head.left);
  expect(fold.rect.right).toBeLessThanOrEqual(head.right);
  expect(fold.rect.top).toBeGreaterThanOrEqual(head.top);
  expect(fold.rect.bottom).toBeLessThanOrEqual(head.bottom);
  expect(fold.rect.right).toBeLessThanOrEqual(layout.viewportWidth);
}

/**
 * The summary's text starts at the head's start side: flush with its box
 * there, whether it fits or overflows the other end, and the box sits at
 * the head's start, inside its 12 px padding.
 */
export function expectTextAtStart(layout: HeadLayout, rtl: boolean) {
  const { summary, head } = layout;
  if (rtl && summary.textWidth <= summary.clientWidth + 1) {
    expect(summary.textRect.right).toBeCloseTo(summary.rect.right, 0);
  } else {
    expect(summary.textRect.left).toBeCloseTo(summary.rect.left, 0);
  }
  if (rtl) expect(head.right - summary.rect.right).toBeLessThanOrEqual(16);
  else expect(summary.rect.left - head.left).toBeLessThanOrEqual(16);
}
