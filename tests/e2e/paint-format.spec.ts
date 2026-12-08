/**
 * Smart toolbar design pass (§1–5) on desktop: the bubble's Paint format
 * brush (mouse, keyboard, Esc), Repeat with nothing remembered, the
 * status pill, a brush click before the lazy engine lands, and Your
 * formats in the text style dropdown. Touch Paint format and the phone
 * pill are in `mobile-bar.spec.ts`.
 */
import { mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";
import {
  CHUNK_MARKERS,
  holdChunk,
  LAZY_CHUNK_TIMEOUT_MS,
} from "./helpers/lazy-chunk";
import { openPalette } from "./helpers/palette";

const text = (value: string, marks?: unknown[]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    {
      type: "paragraph",
      content: [
        text("source", [
          { type: "bold" },
          { type: "highlight", attrs: { color: "yellow" } },
        ]),
        text(" then target words here"),
      ],
    },
    { type: "paragraph", content: [text("another plain line")] },
  ],
};

const bubbleToolbar = (page: Page) =>
  page.getByRole("toolbar", { name: "Selection formatting" });
const brush = (page: Page) =>
  bubbleToolbar(page).getByRole("button", { name: "Paint format" });
const pill = (page: Page) => page.locator('[data-status-pill="desktop"]');
const row = (page: Page) =>
  page.getByRole("toolbar", { name: "Formatting", exact: true });
const repeatKey = process.platform === "darwin" ? "Meta+Alt+KeyV" : "F4";

async function openDoc(page: Page) {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
}

/** The document position range of the first `needle`. */
async function rangeOf(page: Page, needle: string) {
  return page.evaluate((target) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    let from = -1;
    editor.state.doc.descendants((node, pos) => {
      if (from >= 0 || !node.isText) return from < 0;
      const at = node.text?.indexOf(target) ?? -1;
      if (at >= 0) from = pos + at;
      return from < 0;
    });
    if (from < 0) throw new Error(`"${target}" not found`);
    return { from, to: from + target.length };
  }, needle);
}

async function select(page: Page, needle: string) {
  const range = await rangeOf(page, needle);
  await page.evaluate(
    (r) => window.__tiptap_editor?.chain().focus().setTextSelection(r).run(),
    range,
  );
  // Tiptap focuses a frame later: keys before that go to the page.
  await expect(page.locator(".tiptap")).toBeFocused();
}

/** Drag-selects `needle` with the mouse (a real pointer selection). */
async function dragSelect(page: Page, needle: string) {
  const range = await rangeOf(page, needle);
  const box = await page.evaluate(({ from, to }) => {
    const view = window.__tiptap_editor?.view;
    if (!view) throw new Error("editor missing");
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    return {
      x1: start.left + 1,
      x2: end.right - 1,
      y: (start.top + start.bottom) / 2,
    };
  }, range);
  await page.mouse.move(box.x1, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x2, box.y, { steps: 5 });
  await page.mouse.up();
}

/** Waits until `locator`'s box holds still for two frames (animation, flips). */
async function settle(locator: ReturnType<Page["locator"]>) {
  await expect
    .poll(() =>
      locator.evaluate(
        (el) =>
          new Promise<boolean>((resolve) => {
            const first = JSON.stringify(el.getBoundingClientRect());
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                resolve(JSON.stringify(el.getBoundingClientRect()) === first),
              ),
            );
          }),
      ),
    )
    .toBe(true);
}

/** Mark names on the first text node of `needle`. */
const marksOf = (page: Page, needle: string) =>
  page.evaluate(async (target) => {
    const editor = window.__tiptap_editor;
    let names: string[] = [];
    editor?.state.doc.descendants((node) => {
      if (node.isText && node.text?.includes(target)) {
        names = node.marks.map((mark) => mark.type.name).sort();
        return false;
      }
      return true;
    });
    return names;
  }, needle);

test.describe("Paint format", () => {
  test("by mouse: click the brush, drag over text; one undo step", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "source");
    await expect(brush(page)).toBeVisible();
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await expect(pill(page)).toHaveText("Select text to paint · Esc to cancel");
    await expect(
      page.getByRole("status").filter({
        hasText: "Picked up Bold, Yellow highlight. Select text to apply.",
      }),
    ).toBeAttached();
    // The copy cursor while armed.
    await expect(page.locator(".document-editor-content")).toHaveClass(
      /is-painting/,
    );
    expect(
      await page
        .locator(".tiptap p")
        .first()
        .evaluate((el) => getComputedStyle(el).cursor),
    ).toBe("copy");

    await dragSelect(page, "target");
    await expect
      .poll(() => marksOf(page, "target"))
      .toEqual(["bold", "highlight"]);
    await expect(pill(page)).toHaveText("Formatting applied");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
    // One undo step.
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => marksOf(page, "target")).toEqual([]);
    expect(await marksOf(page, "source")).toEqual(["bold", "highlight"]);
  });

  test("by keyboard: Alt+F10 to the brush, Esc back to the text, select, ⌘⌥V", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "source");
    await expect(brush(page)).toBeVisible();
    await page.keyboard.press("Alt+F10");
    for (let step = 0; step < 10; step += 1) {
      if (await brush(page).evaluate((el) => el === document.activeElement)) {
        break;
      }
      await page.keyboard.press("ArrowRight");
    }
    await expect(brush(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    // Esc on the brush returns to the text and keeps Paint format armed.
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect(page.locator(".document-editor-content")).toHaveClass(
      /is-painting/,
    );
    // The next selection, then the key paints it (still armed).
    await select(page, "target");
    await page.keyboard.press(repeatKey);
    await expect
      .poll(() => marksOf(page, "target"))
      .toEqual(["bold", "highlight"]);
    await expect(pill(page)).toHaveText("Formatting applied");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
  });

  test("by keyboard: activating the brush again applies to the new selection", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    // Armed before the selection moves: a click before the lazy engine
    // lands waits for it and is dropped if the selection has moved since.
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await select(page, "another");
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await brush(page).focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => marksOf(page, "another"))
      .toEqual(["bold", "highlight"]);
  });

  test("Esc in the text cancels without applying", async ({ page }) => {
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
    await expect(pill(page)).toHaveCount(0);
    await dragSelect(page, "target");
    await page.waitForTimeout(200);
    expect(await marksOf(page, "target")).toEqual([]);
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
  });

  test("a second click on the same selection cancels", async ({ page }) => {
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
  });

  test("on the first line the pill stays clear of the bubble, so the brush again cancels", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDoc(page);
    // A long page scrolled a little: the bubble over the first body line
    // then sits where the pill goes, 8px under the sticky row.
    await page.evaluate((doc) => {
      const filler = Array.from({ length: 40 }, (_, i) => ({
        type: "paragraph",
        content: [{ type: "text", text: `Filler line ${i + 1}` }],
      }));
      const [title, first, ...rest] = doc.content;
      window.__tiptap_editor?.commands.setContent({
        ...doc,
        content: [
          title,
          {
            ...first,
            content: [
              ...(first.content ?? []),
              { type: "text", text: " and more words across the page" },
            ],
          },
          ...rest,
          ...filler,
        ],
      });
    }, DOC);
    await page.locator(".document-editor-wrapper").evaluate((el) => {
      el.scrollTop = 30;
    });
    // Six characters under the page column's centre, on the first body
    // line: the bubble centres on them, as the pill centres on the column.
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      const column = document
        .querySelector(".document-editor-content")
        ?.getBoundingClientRect();
      const line = document.querySelector(".tiptap p")?.getBoundingClientRect();
      if (!editor || !column || !line) throw new Error("editor missing");
      const at = editor.view.posAtCoords({
        left: column.left + column.width / 2,
        top: line.top + line.height / 2,
      });
      if (!at) throw new Error("no position under the column's centre");
      editor
        .chain()
        .focus()
        .setTextSelection({ from: at.pos - 3, to: at.pos + 3 })
        .run();
    });
    const panel = page.locator(
      '[data-smart-bubble][data-state="open"] .st-bubble-panel',
    );
    await expect(panel).toBeVisible();
    await settle(panel);
    // Where the pill would have gone: centred 8px under the sticky row.
    const clash = await panel.evaluate((el) => {
      const row = document
        .querySelector('.document-editor-wrapper > [data-slot="toolbar"]')
        ?.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return box.top < (row?.bottom ?? 0) + 8 + 36;
    });
    expect(clash).toBe(true);
    await brush(page).click();
    await expect(pill(page)).toHaveText("Select text to paint · Esc to cancel");
    await settle(panel);
    await settle(pill(page));
    const [a, b, rowBox] = await Promise.all([
      pill(page).boundingBox(),
      panel.boundingBox(),
      row(page).boundingBox(),
    ]);
    if (!a || !b || !rowBox) throw new Error("pill, bubble or row missing");
    // Never under the sticky row, which the bubble can slide beneath.
    expect(a.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height + 7.5);
    const apart =
      a.x >= b.x + b.width ||
      b.x >= a.x + a.width ||
      a.y >= b.y + b.height ||
      b.y >= a.y + a.height;
    expect(apart).toBe(true);
    // A real click: it would fail if the pill covered the brush.
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
  });

  test("a pill already shown moves clear when the bubble appears over it, and back when it goes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDoc(page);
    await page.evaluate((doc) => {
      const filler = Array.from({ length: 40 }, (_, i) => ({
        type: "paragraph",
        content: [{ type: "text", text: `Filler line ${i + 1}` }],
      }));
      const [title, first, ...rest] = doc.content;
      window.__tiptap_editor?.commands.setContent({
        ...doc,
        content: [
          title,
          {
            ...first,
            content: [
              ...(first.content ?? []),
              { type: "text", text: " and more words across the page" },
            ],
          },
          ...rest,
          ...filler,
        ],
      });
    }, DOC);
    await page.locator(".document-editor-wrapper").evaluate((el) => {
      el.scrollTop = 30;
    });
    // The pill first, centred under the row, with no bubble.
    await select(page, "Filler line 9");
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      editor?.commands.setTextSelection(editor.state.selection.to);
    });
    await page.keyboard.press(repeatKey);
    await expect(pill(page)).toContainText("Nothing to repeat yet.");
    // Held as if hovered (the mouse stays put): it outlasts its timer.
    await pill(page).dispatchEvent("pointerenter");
    await settle(pill(page));
    const centred = await pill(page).boundingBox();
    // Then the bubble, over the first body line under the column's centre.
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      const column = document
        .querySelector(".document-editor-content")
        ?.getBoundingClientRect();
      const line = document.querySelector(".tiptap p")?.getBoundingClientRect();
      if (!editor || !column || !line) throw new Error("editor missing");
      const at = editor.view.posAtCoords({
        left: column.left + column.width / 2,
        top: line.top + line.height / 2,
      });
      if (!at) throw new Error("no position under the column's centre");
      editor.commands.setTextSelection({ from: at.pos - 3, to: at.pos + 3 });
    });
    const panel = page.locator(
      '[data-smart-bubble][data-state="open"] .st-bubble-panel',
    );
    await expect(panel).toBeVisible();
    await settle(panel);
    await settle(pill(page));
    const [a, b] = await Promise.all([
      pill(page).boundingBox(),
      panel.boundingBox(),
    ]);
    if (!a || !b || !centred) throw new Error("pill or bubble missing");
    // Beside the bubble, or below it when the row has no room beside.
    expect(a).not.toEqual(centred);
    const apart =
      a.x >= b.x + b.width ||
      b.x >= a.x + a.width ||
      a.y >= b.y + b.height ||
      b.y >= a.y + a.height;
    expect(apart).toBe(true);
    // The bubble goes (a caret): the pill goes back under the row's centre.
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      editor?.commands.setTextSelection(editor.state.selection.to);
    });
    await expect(panel).toHaveCount(0);
    await settle(pill(page));
    const back = await pill(page).boundingBox();
    expect(Math.abs((back?.x ?? 0) - centred.x)).toBeLessThanOrEqual(1);
    expect(Math.abs((back?.y ?? 0) - centred.y)).toBeLessThanOrEqual(1);
  });

  test("Esc on the toolbar keeps the pill while armed; Esc in the text cancels and closes it", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(pill(page)).toBeVisible();
    // Hovered: the pill outlasts its timer while the test runs.
    await pill(page).hover();
    await page.keyboard.press("Alt+F10");
    await expect(page.locator(".tiptap")).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect(page.locator(".document-editor-content")).toHaveClass(
      /is-painting/,
    );
    await expect(pill(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
    await expect(pill(page)).toHaveCount(0);
  });

  test("⋯ → Paint format arms it too", async ({ page }) => {
    await openDoc(page);
    await select(page, "source");
    await row(page).getByRole("button", { name: "More formatting" }).click();
    await page.getByRole("menuitem", { name: "Paint format" }).click();
    await expect(pill(page)).toHaveText("Select text to paint · Esc to cancel");
    await dragSelect(page, "target");
    await expect
      .poll(() => marksOf(page, "target"))
      .toEqual(["bold", "highlight"]);
  });
});

/**
 * The brush clicked before the lazy engine has landed: pressed at once,
 * and the next selection is painted with what was under the click once
 * it lands.
 */
test.describe("Paint format before the engine lands", () => {
  const BOLD_YELLOW = ["bold", "highlight"];

  test("pressed at once; a drag made while it loads is painted when it lands", async ({
    page,
  }) => {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await expect(pill(page)).toHaveText("Select text to paint · Esc to cancel");
    await expect(page.locator(".document-editor-content")).toHaveClass(
      /is-painting/,
    );

    await dragSelect(page, "target");
    // The bubble follows the new selection, brush still pressed.
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    expect(await marksOf(page, "target")).toEqual([]);

    engine.release();
    await expect.poll(() => marksOf(page, "target")).toEqual(BOLD_YELLOW);
    expect(await marksOf(page, "source")).toEqual(BOLD_YELLOW);
    await expect(pill(page)).toHaveText("Formatting applied");
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );
    await engine.restore();
  });

  test("the picked-up range follows edits made while it loads", async ({
    page,
  }) => {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    // A plain paragraph before the source's: an unmapped range would now
    // cover "plain words" and paint plain.
    const { from } = await rangeOf(page, "source");
    await page.evaluate((at) => {
      window.__tiptap_editor?.commands.insertContentAt(at - 1, {
        type: "paragraph",
        content: [{ type: "text", text: "plain words" }],
      });
    }, from);
    expect((await rangeOf(page, "source")).from).toBeGreaterThan(from + 6);
    await dragSelect(page, "target");
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");

    engine.release();
    await expect.poll(() => marksOf(page, "target")).toEqual(BOLD_YELLOW);
    expect(await marksOf(page, "plain words")).toEqual([]);
    await engine.restore();
  });

  test("a second click or Esc while it loads cancels; nothing is painted", async ({
    page,
  }) => {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
    await expect(pill(page)).toHaveCount(0);

    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".tiptap")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".document-editor-content")).not.toHaveClass(
      /is-painting/,
    );

    await dragSelect(page, "target");
    // `v11-engine.ts` fires this as it installs.
    await page.evaluate(() => {
      document.documentElement.dataset.engineLanded = "no";
      window.addEventListener("tinydocy:v11-engine", () => {
        document.documentElement.dataset.engineLanded = "yes";
      });
    });
    engine.release();
    await expect(page.locator("html")).toHaveAttribute(
      "data-engine-landed",
      "yes",
    );
    await engine.restore();
    // A frame for anything queued on the landing.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    expect(await marksOf(page, "target")).toEqual([]);
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
  });

  test("a click in the text then Shift+arrows while it loads only arms; nothing is painted", async ({
    page,
  }) => {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");

    // A plain click leaves a caret in "target", then the keyboard selects.
    const { from } = await rangeOf(page, "target");
    const at = await page.evaluate((pos) => {
      const coords = window.__tiptap_editor?.view.coordsAtPos(pos);
      if (!coords) throw new Error("editor missing");
      return { x: coords.left + 1, y: (coords.top + coords.bottom) / 2 };
    }, from + 1);
    await page.mouse.click(at.x, at.y);
    const selection = () =>
      page.evaluate(() => {
        const sel = window.__tiptap_editor?.state.selection;
        return sel ? sel.to - sel.from : -1;
      });
    await expect.poll(selection).toBe(0);
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(selection).toBe(2);

    engine.release();
    await expect(
      page.getByRole("status").filter({ hasText: /^Picked up / }),
    ).toBeAttached();
    await engine.restore();
    // A frame for anything queued on the landing.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    const marked = await page.evaluate(() => {
      const texts: string[] = [];
      window.__tiptap_editor?.state.doc.descendants((node) => {
        if (node.isText && node.marks.length > 0) texts.push(node.text ?? "");
      });
      return texts;
    });
    expect(marked).toEqual(["source"]);
    expect(await selection()).toBe(2);
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("selecting by keyboard while it loads, then ⌘⌥V, paints", async ({
    page,
  }) => {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await openDoc(page);
    await select(page, "source");
    await brush(page).click();
    await expect(brush(page)).toHaveAttribute("aria-pressed", "true");
    await select(page, "target");
    await page.keyboard.press(repeatKey);
    engine.release();
    await expect.poll(() => marksOf(page, "target")).toEqual(BOLD_YELLOW);
    await expect(brush(page)).toHaveAttribute("aria-pressed", "false");
    await engine.restore();
  });
});

/**
 * Design-review screenshots of an early brush click (engine chunk held),
 * at 1440 (bubble, mouse) and 375 (phone cells, touch), light and dark:
 * right after the click, after selecting the target, and once it lands.
 * `PAINT_EARLY_SCREENS_DIR=<dir>` turns them on.
 */
const EARLY_SCREENS = process.env.PAINT_EARLY_SCREENS_DIR;

async function shootEarly(
  page: Page,
  name: string,
  { touch }: { touch: boolean },
) {
  if (!EARLY_SCREENS) return;
  mkdirSync(EARLY_SCREENS, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    const engine = await holdChunk(page, CHUNK_MARKERS.engine);
    await setTheme(page, theme);
    await openDoc(page);
    await page.addStyleTag({
      content: "nextjs-portal { display: none !important; }",
    });
    const shot = async (state: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({
        path: `${EARLY_SCREENS}/${name}-${state}-${theme}.png`,
      });
    };
    await select(page, "source");
    const brushNow = page
      .getByRole("toolbar", { name: "Selection formatting" })
      .getByRole("button", { name: "Paint format" });
    if (touch) await brushNow.tap();
    else await brushNow.click();
    await shot("1-clicked");
    if (touch) {
      await select(page, "target");
      await brushNow.tap();
    } else {
      await dragSelect(page, "target");
    }
    await shot("2-target-selected");
    engine.release();
    await engine.restore();
    await shot("3-landed");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
}

test.describe("early brush screenshots (1440)", () => {
  test.skip(!EARLY_SCREENS, "PAINT_EARLY_SCREENS_DIR only");
  test.use({ viewport: { width: 1440, height: 900 } });
  test("bubble", async ({ page }) => {
    await shootEarly(page, "1440-bubble", { touch: false });
  });
});

test.describe("early brush screenshots (375)", () => {
  test.skip(!EARLY_SCREENS, "PAINT_EARLY_SCREENS_DIR only");
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 812 },
  });
  test("phone cells", async ({ page }) => {
    await shootEarly(page, "375-phone", { touch: true });
  });
});

test.describe("Repeat formatting", () => {
  test("with nothing remembered the key shows why on the pill", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "target");
    await page.keyboard.press(repeatKey);
    const reason =
      "Nothing to repeat yet. Format some text or use Paint format.";
    await expect(pill(page)).toHaveText(reason);
    await expect(
      page.getByRole("status").filter({ hasText: reason }),
    ).toBeAttached();
    // 8px under the sticky row, centred over the page column.
    await pill(page).evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );
    const [pillBox, rowBox, column] = await Promise.all([
      pill(page).boundingBox(),
      row(page).boundingBox(),
      page.locator(".document-editor-content").boundingBox(),
    ]);
    expect(
      Math.round((pillBox?.y ?? 0) - (rowBox?.y ?? 0) - (rowBox?.height ?? 0)),
    ).toBe(8);
    expect(
      Math.abs(
        (pillBox?.x ?? 0) +
          (pillBox?.width ?? 0) / 2 -
          ((column?.x ?? 0) + (column?.width ?? 0) / 2),
      ),
    ).toBeLessThanOrEqual(1);
    // Closes on its own after 2.5 s.
    await expect(pill(page)).toHaveCount(0, { timeout: 4000 });
  });

  test("after use the pill says what it repeated", async ({ page }) => {
    await openDoc(page);
    await select(page, "target");
    await page.keyboard.press("ControlOrMeta+b");
    await select(page, "another");
    await page.keyboard.press(repeatKey);
    await expect(pill(page)).toHaveText("Repeated Bold");
  });
});

const SAVED = {
  v: 1,
  formats: [
    {
      id: "fwarn",
      name: "Warning",
      bundle: { bold: true, textColor: "red" },
    },
    { id: "fnote", name: "Note", bundle: { italic: true } },
  ],
};

test.describe("Your formats in the text style dropdown", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((formats) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("tinydocy-formats", JSON.stringify(formats));
        sessionStorage.setItem("seeded", "1");
      }
    }, SAVED);
  });

  const styleMenu = (page: Page) =>
    row(page).getByRole("button", { name: "Text", exact: true });

  test("each format is named in its own formatting and applies in one step", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "target");
    await styleMenu(page).click();
    const menu = page.getByRole("menu", { name: "Text style" });
    // Your formats is its own chunk, fetched on this first open.
    const formats = menu.getByRole("group", { name: "Your formats" });
    await expect(formats).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    const warning = menu.getByRole("menuitem", {
      name: "Warning",
      exact: true,
    });
    await expect(warning).toHaveAccessibleDescription("Bold, Red text");
    const preview = warning.locator(".st-format-preview");
    expect(
      await preview.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.fontWeight, style.color];
      }),
    ).toEqual(["700", "rgb(220, 38, 38)"]);
    // No "In this doc", no "Repeat formatting: …", no "Copy formatting".
    await expect(menu.getByText("In this doc")).toHaveCount(0);
    await expect(
      menu.getByText(/Repeat formatting|Copy formatting/),
    ).toHaveCount(0);
    await warning.click();
    await expect(menu).toBeHidden();
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect
      .poll(() => marksOf(page, "target"))
      .toEqual(["bold", "textColor"]);
    await expect(pill(page)).toHaveText("Applied ‘Warning’");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => marksOf(page, "target")).toEqual([]);
  });

  test("Save selection as format… opens the save view; the new format is listed", async ({
    page,
  }) => {
    await openDoc(page);
    // Nothing to save on plain text: disabled with the reason.
    await select(page, "target");
    await styleMenu(page).click();
    const save = page.getByRole("menuitem", {
      name: "Save selection as format…",
    });
    // Your formats is its own chunk, fetched on this first open.
    await expect(save).toHaveAttribute("aria-disabled", "true", {
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
    await expect(save).toHaveAccessibleDescription(
      "Select formatted text to save it.",
    );
    // Visible as a second line (design pass §10); only the label dims.
    const reason = save.locator('[data-slot="dropdown-menu-reason"]');
    await expect(reason).toBeVisible();
    await expect(reason).toHaveText("Select formatted text to save it.");
    expect(await reason.evaluate((el) => getComputedStyle(el).opacity)).toBe(
      "1",
    );
    // The label dims, and the reason is read once: not in the name.
    await expect(save).toHaveAccessibleName("Save selection as format…");
    expect(
      await save
        .getByText("Save selection as format…")
        .evaluate((el) => getComputedStyle(el).opacity),
    ).toBe("0.5");
    await page.keyboard.press("Escape");

    await select(page, "source");
    await styleMenu(page).click();
    await save.click();
    const name = page.locator("[data-command-palette] input");
    await expect(name).toBeFocused();
    await name.fill("Callout");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-command-palette]")).toHaveCount(0);
    await expect(pill(page)).toContainText("Callout");
    await select(page, "target");
    await styleMenu(page).click();
    await expect(
      page.getByRole("menuitem", { name: "Callout", exact: true }),
    ).toBeVisible();
  });

  test("Remove a format ▸ removes at once, with Undo on the pill", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "target");
    await styleMenu(page).click();
    await page.getByRole("menuitem", { name: "Remove a format" }).click();
    const submenu = page.getByRole("menu", { name: "Remove a format" });
    await submenu.getByRole("menuitem", { name: "Warning" }).click();
    await expect(pill(page)).toContainText("Removed ‘Warning’");
    const stored = () =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("tinydocy-formats") ?? "{}",
        ).formats.map((format: { name: string }) => format.name),
      );
    expect(await stored()).toEqual(["Note"]);
    await pill(page).getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(stored).toEqual(["Warning", "Note"]);
    await styleMenu(page).click();
    await expect(
      page.getByRole("menuitem", { name: "Warning", exact: true }),
    ).toBeVisible();
  });

  test("after the pill, the palette offers Restore first; Enter puts it back in place", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    await openDoc(page);
    await select(page, "target");
    await styleMenu(page).click();
    await page.getByRole("menuitem", { name: "Remove a format" }).click();
    await page
      .getByRole("menu", { name: "Remove a format" })
      .getByRole("menuitem", { name: "Warning" })
      .click();
    await expect(pill(page)).toContainText("Removed ‘Warning’");
    // Undo on the pill lasts 5 s; a keyboard user can come back later.
    await expect(pill(page)).toBeHidden({ timeout: 10_000 });
    const stored = () =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("tinydocy-formats") ?? "{}",
        ).formats.map((format: { name: string }) => format.name),
      );
    expect(await stored()).toEqual(["Note"]);

    await page.locator(".tiptap").focus();
    await openPalette(page);
    const palette = page.locator("[data-command-palette]");
    const suggested = palette.getByRole("group", { name: "Suggested here" });
    const restore = suggested.getByRole("option").first();
    await expect(restore).toHaveAccessibleName("Restore ‘Warning’");
    await expect(restore).toHaveAttribute("aria-selected", "true");
    // Only there.
    await expect(
      palette.getByRole("option", { name: "Restore ‘Warning’" }),
    ).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect.poll(stored).toEqual(["Warning", "Note"]);
    await expect(pill(page)).toContainText("Restored ‘Warning’");

    // Done: the next open has no Restore, and Recent did not keep it.
    await page.keyboard.press("Alt+Slash");
    await expect(palette.getByRole("option").first()).toBeVisible();
    await expect(palette.getByText(/^Restore ‘/)).toHaveCount(0);
    await page.keyboard.press("Escape");
  });
});
