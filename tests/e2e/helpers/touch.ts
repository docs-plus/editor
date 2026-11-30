import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Phones and tablets §9.2 (M28): helpers every touch spec shares.
 */

/**
 * Waits until `scroller` is at rest (its scroll position unchanged across
 * two polls). A touch pan leaves the page coasting, and a tap that stops a
 * coasting page only stops it, as on any phone (Chromium on Linux drops
 * the click), so every touch spec taps only once the page is still.
 */
export async function waitForScrollRest(scroller: Locator): Promise<void> {
  let last = "";
  await expect
    .poll(
      async () => {
        const at = await scroller.evaluate(
          (el) => `${el.scrollTop},${el.scrollLeft}`,
        );
        const still = at === last;
        last = at;
        return still;
      },
      { intervals: [250] },
    )
    .toBe(true);
}

export interface SmallTarget {
  name: string;
  width: number;
  height: number;
}

/**
 * The target-size audit (§5.3, WCAG 2.5.5): every visible control under
 * `scope` (buttons, links, form controls, menu items, `[role=button]`,
 * tabs) whose box is under `min` CSS px in either direction. A control
 * whose hit area is padded by a `::before`/`::after` larger than its box
 * is measured by that pseudo-element's box as well. Controls inside
 * `exclude` are left out. By default that is everything under `.tiptap`:
 * the document's own content and with it any chrome a node view draws
 * there (Mermaid, media and code block toolbars), which this audit does
 * not cover (M18 checks those packages at 375 px).
 */
export function smallTargets(
  page: Page,
  scope: string,
  { min = 44, exclude = ".tiptap" }: { min?: number; exclude?: string } = {},
): Promise<SmallTarget[]> {
  return page.evaluate(
    ([selector, size, skip]) => {
      const CONTROLS =
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"]';
      const out: { name: string; width: number; height: number }[] = [];
      for (const root of document.querySelectorAll(selector)) {
        for (const el of root.querySelectorAll<HTMLElement>(CONTROLS)) {
          if (
            !el.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            })
          )
            continue;
          if (el.closest("[inert], [aria-hidden='true']")) continue;
          // The document's own content (links, node views) is not chrome.
          if (skip && el.closest(skip)) continue;
          const box = el.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          let width = box.width;
          let height = box.height;
          for (const pseudo of ["::before", "::after"]) {
            const style = getComputedStyle(el, pseudo);
            if (style.content === "none" || style.position !== "absolute")
              continue;
            width = Math.max(width, Number.parseFloat(style.width) || 0);
            height = Math.max(height, Number.parseFloat(style.height) || 0);
          }
          if (width + 0.5 >= size && height + 0.5 >= size) continue;
          out.push({
            name: (
              el.getAttribute("aria-label") ??
              el.textContent ??
              el.tagName
            )
              .trim()
              .slice(0, 40),
            width: Math.round(width),
            height: Math.round(height),
          });
        }
      }
      return out;
    },
    [scope, min, exclude] as const,
  );
}
