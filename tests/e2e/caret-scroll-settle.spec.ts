/**
 * The caret stays in view after a long paste in the Default look (#481).
 * Off-screen top-level blocks take an estimated height until they first
 * render (`content-visibility: auto`, `document-editor.scss`), so
 * ProseMirror scrolls to a caret measured past dozens of estimates. A frame
 * later the blocks near the screen render at their real height and push
 * the caret down; the scroll is settled once they have (`CaretBlockVisible`
 * in `extensions/render-once`). Before the fix the caret ended about a
 * screen below the visible area. Desktop width, and a phone in landscape
 * with the keyboard up; a wheel turned during the settle ends it.
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "./helpers/a11y";
import { dispatchClipboardEvent } from "./helpers/clipboard-event";

const SENTENCE =
  "The keyboard covers half the phone, so the caret must stay in view while the page turns. ";

/**
 * Forty paragraphs of eight lines or so: far taller than one screen, and
 * twice the estimate, so only the settled scroll keeps the caret in view.
 */
const PASTE = Array.from(
  { length: 40 },
  (_, i) => `${i}: ${SENTENCE.repeat(6)}`,
).join("\n\n");

/** Opens a new document in the Default look, caret in a new paragraph. */
async function openDefaultLook(page: Page, browserName: string) {
  await page.addInitScript(() => {
    localStorage.setItem("tinydocy-look", "new");
  });
  await openToolbarTestDoc(page);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-page-style",
    "classic",
  );
  // Chromium's scroll anchoring can keep the caret in view by luck, so it
  // is off there. Firefox keeps it on: it lost the caret with anchoring
  // on, the case its users hit (the nightly `firefox` project runs this).
  if (browserName !== "firefox") {
    await page.addStyleTag({
      content: "* { overflow-anchor: none !important; }",
    });
  }
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    editor.chain().focus("end").createParagraphNear().run();
  });
}

/** Waits `count` frames: the blocks near the screen render in the next. */
const frames = (page: Page, count: number) =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, count);

/**
 * The caret against the space left for it: under the sticky row on wide
 * screens, above the phone bar (which rides the keyboard) on narrow ones.
 */
const caretPlace = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    const { head } = editor.state.selection;
    const coords = editor.view.coordsAtPos(head);
    const bar = document.querySelector<HTMLElement>("[data-mobile-bar]");
    const row = document.querySelector<HTMLElement>(
      '[data-slot="toolbar"][data-variant="fixed"]',
    );
    return {
      top: coords.top,
      bottom: coords.bottom,
      ceiling: row?.checkVisibility() ? row.getBoundingClientRect().bottom : 0,
      floor: bar?.checkVisibility()
        ? bar.getBoundingClientRect().top
        : window.innerHeight,
      atEnd: head === editor.state.doc.content.size - 1,
    };
  });

async function pasteAndExpectCaretInView(page: Page) {
  await dispatchClipboardEvent(page, "paste", { "text/plain": PASTE });
  await expect
    .poll(() => page.evaluate(() => window.__tiptap_editor?.getText() ?? ""))
    .toContain("39: The keyboard");
  await frames(page, 10);
  const place = await caretPlace(page);
  expect(place.atEnd).toBe(true);
  expect(place.top).toBeGreaterThanOrEqual(place.ceiling);
  expect(place.bottom).toBeLessThanOrEqual(place.floor);
}

test("a long paste keeps the caret in view at desktop width", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDefaultLook(page, browserName);
  await pasteAndExpectCaretInView(page);
});

test("a wheel turned during the settle leaves the page where it went", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDefaultLook(page, browserName);
  await dispatchClipboardEvent(page, "paste", { "text/plain": PASTE });
  // A frame after the paste's scroll, the user scrolls a few screens up:
  // blocks above the caret render on the way and move it, which must not
  // pull the page back down to the caret.
  const place = await page.evaluate(async () => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    let scroller = (editor.view.dom as HTMLElement).parentElement;
    while (
      scroller &&
      !(
        scroller.scrollHeight > scroller.clientHeight &&
        /auto|scroll/.test(getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    const target = scroller ?? document.scrollingElement;
    if (!target) throw new Error("no scroller");
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    target.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, deltaY: -3000 }),
    );
    target.scrollTop -= 3000;
    const scrolledTo = target.scrollTop;
    for (let i = 0; i < 20; i++) await frame();
    return { scrolledTo, end: target.scrollTop };
  });
  // Scroll anchoring (on in Firefox) may move the page by a block's
  // growth; pulled back to the caret, it would be 3,000 px further down.
  expect(Math.abs(place.end - place.scrolledTo)).toBeLessThan(360);
});

test.describe("phone in landscape, keyboard up", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 667, height: 375 }, // iPhone SE, landscape
  });

  test("a long paste keeps the caret above the bar", async ({
    page,
    browserName,
  }) => {
    await openDefaultLook(page, browserName);
    const bar = page.locator("[data-mobile-bar]");
    await expect(bar).toBeVisible();
    // Stands in for the keyboard (no on-screen keyboard in Chromium): the
    // visual viewport loses 150 px and the bar rides it.
    await page.evaluate((keyboard) => {
      const vv = window.visualViewport;
      if (!vv) throw new Error("no visualViewport");
      Object.defineProperty(vv, "height", {
        configurable: true,
        get: () => window.innerHeight - keyboard,
      });
      vv.dispatchEvent(new Event("resize"));
    }, 150);
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--keyboard-inset"),
        ),
      )
      .toBe("150px");
    await pasteAndExpectCaretInView(page);
  });
});
