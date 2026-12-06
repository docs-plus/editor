import { expect, type Page } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { EditorPage } from "./editor-page";

/** The sankey from #507, whose labels overlapped at phone width. */
export const ISSUE_SANKEY = `sankey-beta
Home screen card,Planned walk,48
Home screen card,Browsed trees,22
Shared link,Planned walk,18
Shared link,Browsed trees,12
Planned walk,Finished walk,52
Planned walk,Left early,14
Browsed trees,Planned walk,9`;

/** Opens a fresh document holding one Mermaid block and waits for it. */
export async function openDiagram(page: Page, source: string): Promise<void> {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  const doc: JSONContent = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Diagram" }],
      },
      {
        type: "codeBlock",
        attrs: { language: "mermaid" },
        content: [{ type: "text", text: source }],
      },
    ],
  };
  await editor.setContent(doc);
  const frame = page.locator(".mermaid-diagram");
  await frame.scrollIntoViewIfNeeded();
  await expect(frame.locator("svg.pele")).toBeVisible({ timeout: 15_000 });
}

type Box = { label: string; x: number; y: number; w: number; h: number };

/**
 * The drawn diagram: its labels' and nodes' boxes, each pair of labels
 * that intersect, each label drawn over another column's node, and the
 * preview's and the page's sideways overflow.
 */
export function sankeyLayout(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector<HTMLElement>(
      ".mermaid-diagram__diagram",
    );
    const preview = host?.closest<HTMLElement>(".mermaid-diagram__preview");
    const svg = host?.querySelector("svg.pele-sankey");
    if (!host || !preview || !svg) throw new Error("no sankey drawn");
    const box = (el: Element, label: string): Box => {
      const r = el.getBoundingClientRect();
      return { label, x: r.x, y: r.y, w: r.width, h: r.height };
    };
    // The visible text of each label (outlined labels draw a halo first).
    const labels = [...svg.querySelectorAll(".pele-label")].map((g) =>
      box(g.lastElementChild ?? g, g.getAttribute("data-id") ?? ""),
    );
    const nodes = [...svg.querySelectorAll(".pele-sankey-node")].map((n) =>
      box(n, n.getAttribute("data-id") ?? ""),
    );
    const hit = (a: Box, b: Box) =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const overlaps: string[] = [];
    labels.forEach((a, i) => {
      for (const b of labels.slice(i + 1)) {
        if (hit(a, b)) overlaps.push(`${a.label} / ${b.label}`);
      }
      for (const n of nodes) {
        if (n.label !== a.label && hit(a, n)) {
          overlaps.push(`${a.label} over node ${n.label}`);
        }
      }
    });
    return {
      labels: labels.length,
      overlaps,
      svgWidth: svg.getBoundingClientRect().width,
      host: host.clientWidth,
      preview: {
        client: preview.clientWidth,
        scroll: preview.scrollWidth,
      },
      page: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}
