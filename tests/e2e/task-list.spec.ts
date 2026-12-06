import { expect, type Locator, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { type Look, lookMarker } from "./helpers/look";

/**
 * Task-list checkboxes (#500). Tiptap's node view (since 3.33.0) visually
 * hides the span inside the checkbox label (it holds the accessible name),
 * and the input is invisible, so the box and tick are drawn on the label.
 * Runs on the chromium, firefox and (by hand) webkit projects.
 */

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value: string) => ({
  type: "paragraph",
  content: [text(value)],
});
const task = (checked: boolean, value: string, ...nested: object[]) => ({
  type: "taskItem",
  attrs: { checked },
  content: [paragraph(value), ...nested],
});

const TASKS = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Tasks")] },
    {
      type: "taskList",
      content: [
        task(true, "Done task"),
        task(false, "Open task", {
          type: "taskList",
          content: [task(false, "Nested task")],
        }),
      ],
    },
    {
      type: "taskList",
      attrs: { dir: "rtl" },
      content: [task(false, "کار باز")],
    },
  ],
};

async function openTasks(page: Page, look: Look = "new"): Promise<void> {
  await page.addInitScript((marker) => {
    localStorage.setItem("tinydocy-look", marker);
  }, lookMarker(look));
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(TASKS);
}

/** The task item whose own first paragraph reads `value`. */
function item(page: Page, value: string): Locator {
  return page
    .locator(".tiptap")
    .locator(
      `xpath=.//ul[@data-type="taskList"]/li[div/p[normalize-space()="${value}"]]`,
    );
}

type Box = { left: number; top: number; width: number; height: number };

/**
 * The drawn checkbox: the label's `::before`, a block filling the label's
 * content box. `drawn` is false when nothing is drawn there (the bug).
 */
async function checkbox(task: Locator) {
  return task.evaluate((li) => {
    const label = li.querySelector(":scope > label") as HTMLElement;
    const style = getComputedStyle(label);
    const box = getComputedStyle(label, "::before");
    const tick = getComputedStyle(label, "::after");
    const rect = label.getBoundingClientRect();
    const px = (value: string) => Number.parseFloat(value) || 0;
    const left = rect.left + px(style.paddingLeft);
    const top = rect.top + px(style.paddingTop);
    const para = li.querySelector(":scope > div > p") as HTMLElement;
    const width = rect.right - px(style.paddingRight) - left;
    const height = rect.bottom - px(style.paddingBottom) - top;
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    const lineHeight = px(getComputedStyle(para).lineHeight);
    return {
      drawn: box.content !== "none" && box.display !== "none",
      box: { left, top, width, height } satisfies Box,
      // A press on the box lands on the input, whose mousedown Tiptap
      // cancels (Gecko would otherwise move the selection away).
      hitsInput: hit === label.querySelector("input"),
      boxWidth: px(box.width),
      boxHeight: px(box.height),
      borderWidth: px(box.borderTopWidth),
      fontSize: px(getComputedStyle(li).fontSize),
      tickOpacity: Number(tick.opacity),
      tickDrawn: tick.content !== "none",
      outline: box.outlineStyle,
      outlineWidth: px(box.outlineWidth),
      boxBackground: box.backgroundColor,
      tickBackground: tick.backgroundColor,
      cursor: getComputedStyle(label.querySelector("input") as HTMLElement)
        .cursor,
      // Box centre less the first line's centre.
      drift:
        top + height / 2 - (para.getBoundingClientRect().top + lineHeight / 2),
      text: para.getBoundingClientRect(),
      checked: li.getAttribute("data-checked"),
    };
  });
}

async function clickBox(page: Page, task: Locator): Promise<void> {
  const { box } = await checkbox(task);
  await page.mouse.click(box.left + box.width / 2, box.top + box.height / 2);
}

for (const look of ["new", "classic"] as const) {
  test(`the checkbox is visible and toggles its task (${look} look)`, async ({
    page,
  }) => {
    await openTasks(page, look);

    for (const value of ["Done task", "Open task", "Nested task"]) {
      const state = await checkbox(item(page, value));
      expect(state.drawn, `${value}: box drawn`).toBe(true);
      expect(state.boxWidth).toBeGreaterThan(0);
      expect(state.boxHeight).toBeGreaterThan(0);
      // 1em square, with a border, before the text (left-to-right).
      expect(state.boxWidth).toBeCloseTo(state.fontSize, 0);
      expect(state.boxHeight).toBeCloseTo(state.fontSize, 0);
      expect(state.box.width).toBeCloseTo(state.boxWidth, 0);
      expect(state.borderWidth).toBeGreaterThan(0);
      expect(state.box.left + state.box.width).toBeLessThanOrEqual(
        state.text.left,
      );
      expect(state.tickDrawn).toBe(true);
      expect(state.hitsInput, `${value}: box hits the input`).toBe(true);
      expect(
        Math.abs(state.drift),
        `${value}: centred on its line`,
      ).toBeLessThanOrEqual(1);
    }
    expect((await checkbox(item(page, "Done task"))).tickOpacity).toBe(1);
    expect((await checkbox(item(page, "Open task"))).tickOpacity).toBe(0);

    // The box is where a click lands, and the click toggles the task.
    const open = item(page, "Open task");
    await clickBox(page, open);
    await expect(open).toHaveAttribute("data-checked", "true");
    await expect.poll(async () => (await checkbox(open)).tickOpacity).toBe(1);
    // Only that task: the nested one and the done one keep their state.
    await expect(item(page, "Nested task")).toHaveAttribute(
      "data-checked",
      "false",
    );
    await clickBox(page, open);
    await expect(open).toHaveAttribute("data-checked", "false");

    const nested = item(page, "Nested task");
    await clickBox(page, nested);
    await expect(nested).toHaveAttribute("data-checked", "true");
    await expect(open).toHaveAttribute("data-checked", "false");
  });
}

test("the checkbox keeps the span's text as its accessible label", async ({
  page,
}) => {
  await openTasks(page);
  const open = item(page, "Open task");
  await expect(open.getByRole("checkbox").first()).toHaveAccessibleName(
    /Open task/,
  );
  // Tiptap's own visually hidden style stays on the span.
  const span = open.locator(":scope > label > span");
  await expect(span).toHaveCSS("position", "absolute");
  await expect(span).toHaveCSS("width", "1px");
});

test("the checkbox sits on the inline-start side right to left", async ({
  page,
}) => {
  await openTasks(page);
  const state = await checkbox(item(page, "کار باز"));
  expect(state.drawn).toBe(true);
  expect(state.boxWidth).toBeGreaterThan(0);
  expect(state.box.left).toBeGreaterThanOrEqual(state.text.right);
  expect(state.hitsInput).toBe(true);

  const rtl = item(page, "کار باز");
  await clickBox(page, rtl);
  await expect(rtl).toHaveAttribute("data-checked", "true");
});

test("the box stays 1em and centred on its line at text size 32", async ({
  page,
}) => {
  await openTasks(page);
  await page.evaluate(() => {
    document.documentElement.dataset.textSize = "32";
    document.documentElement.style.setProperty("--page-size", "2rem");
  });
  const state = await checkbox(item(page, "Open task"));
  expect(state.fontSize).toBe(32);
  expect(state.boxWidth).toBeCloseTo(32, 0);
  expect(Math.abs(state.drift)).toBeLessThanOrEqual(1);
  expect(state.hitsInput).toBe(true);
});

test("a press beside the box does not toggle the task", async ({ page }) => {
  await openTasks(page);
  const open = item(page, "Open task");
  const { box } = await checkbox(open);
  // The gap between box and text, and the strip above the box: only the
  // box is a target (Gecko and WebKit moved the caret on the label too).
  const points = [
    { x: box.left + box.width + 4, y: box.top + box.height / 2 },
    { x: box.left + box.width / 2, y: box.top - 1 },
  ];
  for (const point of points) {
    const onLabel = await page.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest("label"),
      point,
    );
    expect(onLabel, `${point.x},${point.y} is not on the label`).toBe(false);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(100);
    await expect(open).toHaveAttribute("data-checked", "false");
  }
});

test("a read-only editor does not toggle the task", async ({ page }) => {
  await openTasks(page);
  const open = item(page, "Open task");
  expect((await checkbox(open)).cursor).toBe("pointer");
  await page.evaluate(() => window.__tiptap_editor?.setEditable(false));
  // Nothing to toggle, so no pointer.
  await expect.poll(async () => (await checkbox(open)).cursor).toBe("default");
  await clickBox(page, open);
  // Give the change handler time to (not) run a transaction.
  await page.waitForTimeout(200);
  await expect(open).toHaveAttribute("data-checked", "false");
  expect((await checkbox(open)).tickOpacity).toBe(0);
});

test("a keyboard-focused checkbox shows a focus ring", async ({ page }) => {
  await openTasks(page);
  const open = item(page, "Open task");
  await page.keyboard.press("Shift");
  await open.getByRole("checkbox").first().focus();
  await expect.poll(async () => (await checkbox(open)).outline).toBe("solid");
});

/** The colour's red, green and blue, without its alpha. */
const rgb = (color: string) =>
  color
    .match(/[\d.]+/g)
    ?.slice(0, 3)
    .map(Number);

test("forced colours keep a done task apart from an open one", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "forced colours are emulated in Chromium",
  );
  await page.emulateMedia({ forcedColors: "active" });
  await openTasks(page);
  const done = await checkbox(item(page, "Done task"));
  const canvas = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  );
  // The done box is filled with a system colour, not the canvas, and its
  // tick shows on it (both were dropped to the canvas colour before).
  expect(rgb(done.boxBackground)).not.toEqual(rgb(canvas));
  expect(done.tickOpacity).toBe(1);
  expect(rgb(done.tickBackground)).not.toEqual(rgb(done.boxBackground));
});

/** WCAG contrast of the open box's border against what's behind the list. */
async function borderContrast(task: Locator): Promise<number> {
  return task.evaluate((li) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("no canvas");
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    let element: Element | null = li;
    let background = [255, 255, 255, 255];
    while (element) {
      const color = rgba(getComputedStyle(element).backgroundColor);
      if (color[3] === 255) {
        background = color;
        break;
      }
      element = element.parentElement;
    }
    const label = li.querySelector(":scope > label") as Element;
    const [r, g, b, a] = rgba(
      getComputedStyle(label, "::before").borderTopColor,
    );
    const over = [r, g, b].map(
      (value, i) => (value * a + background[i] * (255 - a)) / 255,
    );
    const luminance = (rgb: number[]) => {
      const [lr, lg, lb] = rgb.map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const [hi, lo] = [luminance(over), luminance(background)].sort(
      (x, y) => y - x,
    );
    return (hi + 0.05) / (lo + 0.05);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`increased contrast gives the open box a 3:1 border (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((value) => {
      localStorage.setItem("tinydocy-theme", value);
    }, theme);
    // The OS setting, which the new look follows (`data-contrast`).
    await page.emulateMedia({ contrast: "more" });
    await openTasks(page);
    await expect(page.locator("html")).toHaveAttribute("data-contrast", "more");
    const open = item(page, "Open task");
    expect(await borderContrast(open)).toBeGreaterThanOrEqual(3);

    await page.keyboard.press("Shift");
    await open.getByRole("checkbox").first().focus();
    await expect.poll(async () => (await checkbox(open)).outlineWidth).toBe(3);
  });
}

for (const look of ["new", "classic"] as const) {
  test(`a touch target never reaches the next task (${look} look)`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      hasTouch: true,
    });
    const page = await context.newPage();
    await openTasks(page, look);
    const coarse = await page.evaluate(
      () => matchMedia("(pointer: coarse)").matches,
    );
    test.skip(!coarse, "this engine reports no coarse pointer with touch");
    const targets = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.tiptap > ul[data-type="taskList"]:first-of-type > li > label > input',
        ),
      ].map((input) => input.getBoundingClientRect().toJSON() as DOMRect),
    );
    expect(targets.length).toBe(2);
    const [first, second] = targets;
    expect(first.width).toBeGreaterThanOrEqual(24);
    expect(first.height).toBeGreaterThanOrEqual(16);
    expect(first.bottom).toBeLessThanOrEqual(second.top + 0.5);
    await context.close();
  });
}

// #506: the open box's border is what shows it is a control (WCAG 1.4.11).
for (const look of ["new", "classic"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`the open box has a 3:1 border (${look} look, ${theme})`, async ({
      page,
    }) => {
      await page.addInitScript((value) => {
        localStorage.setItem("tinydocy-theme", value);
      }, theme);
      await page.emulateMedia({ contrast: "no-preference" });
      await openTasks(page, look);
      const html = page.locator("html");
      await expect(html).not.toHaveAttribute("data-contrast", "more");
      if (theme === "dark") await expect(html).toHaveClass(/\bdark\b/);
      else await expect(html).not.toHaveClass(/\bdark\b/);
      for (const value of ["Open task", "Nested task"]) {
        expect(
          await borderContrast(item(page, value)),
          `${value}: border against the page`,
        ).toBeGreaterThanOrEqual(3);
      }
    });
  }
}

test("an open box prints with the done box's outline", async ({ page }) => {
  await openTasks(page);
  await page.emulateMedia({ media: "print" });
  const border = (value: string) =>
    item(page, value).evaluate(
      (li) =>
        getComputedStyle(
          li.querySelector(":scope > label") as Element,
          "::before",
        ).borderTopColor,
    );
  // Polled: the border's colour change is a short transition.
  await expect.poll(() => border("Open task")).toBe(await border("Done task"));
  expect(await borderContrast(item(page, "Open task"))).toBeGreaterThanOrEqual(
    3,
  );
});

// #503: keyboard access to the boxes.

/** The document, to show that a key changed nothing. */
const docJSON = (page: Page) =>
  page.evaluate(() => window.__tiptap_editor?.getJSON());

/** Focuses a task's box as the keyboard would (`:focus-visible`). */
async function focusBox(task: Locator): Promise<Locator> {
  const box = task.getByRole("checkbox").first();
  await task.page().keyboard.press("Shift");
  await box.focus();
  await expect(box).toBeFocused();
  return box;
}

/** Puts the caret at the end of a task's own first line. */
async function caretInText(task: Locator): Promise<void> {
  await task.locator(":scope > div > p").first().click();
  await task.page().keyboard.press("End");
}

/** Where the caret is: its text block's text and offset. */
const caret = (page: Page) =>
  page.evaluate(() => {
    const selection = window.__tiptap_editor?.state.selection;
    return {
      empty: selection?.empty,
      text: selection?.$from.parent.textContent,
      offset: selection?.$from.parentOffset,
    };
  });

test("the boxes are out of the Tab order", async ({ page }) => {
  await openTasks(page);
  for (const box of await page.locator(".tiptap li > label > input").all())
    await expect(box).toHaveAttribute("tabindex", "-1");
});

for (const key of ["Tab", "Shift+Tab"] as const) {
  test(`${key} on a focused box moves focus and never edits`, async ({
    page,
  }) => {
    await openTasks(page);
    // The hidden caret sits where the key would indent (sink) or outdent
    // (lift) a task: before the fix the box passed the key to the editor.
    await caretInText(item(page, key === "Tab" ? "Open task" : "Nested task"));
    const box = await focusBox(item(page, "Open task"));
    const before = await docJSON(page);
    await page.keyboard.press(key);
    await expect(box).not.toBeFocused();
    // Not onto another box either: a long list is no run of Tab stops.
    expect(
      await page.evaluate(
        () =>
          (document.activeElement as HTMLInputElement | null)?.type ===
          "checkbox",
      ),
    ).toBe(false);
    await page.waitForTimeout(100);
    expect(await docJSON(page)).toEqual(before);
  });
}

test("Space on a focused box toggles it and keeps focus there", async ({
  page,
}) => {
  await openTasks(page);
  const open = item(page, "Open task");
  const box = await focusBox(open);
  await page.keyboard.press("Space");
  await expect(open).toHaveAttribute("data-checked", "true");
  await expect(item(page, "Nested task")).toHaveAttribute(
    "data-checked",
    "false",
  );
  // A frame for Tiptap's change handler, which would focus the editor.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(box).toBeFocused();
  await page.keyboard.press("Space");
  await expect(open).toHaveAttribute("data-checked", "false");
  await expect(box).toBeFocused();
});

test("Escape on a focused box puts the caret at the end of its task", async ({
  page,
}) => {
  await openTasks(page);
  const open = item(page, "Open task");
  await focusBox(open);
  await page.keyboard.press("Escape");
  await expect(page.locator(".tiptap")).toBeFocused();
  await expect
    .poll(() => caret(page))
    .toEqual({ empty: true, text: "Open task", offset: "Open task".length });
  await expect(open).toHaveAttribute("data-checked", "false");
  // The caret is really there: typing lands at the end of the task.
  await page.keyboard.type("!");
  await expect(item(page, "Open task!")).toHaveCount(1);
});

test("Mod+Alt+Enter in a task's text toggles that task as one undo step", async ({
  page,
}) => {
  await openTasks(page);
  await caretInText(item(page, "Nested task"));
  // Typing just before, which the toggle must not take into its undo step.
  await page.keyboard.type(" now");
  const nested = item(page, "Nested task now");
  const line = nested.locator(":scope > div > p").first();
  await page.keyboard.press("ControlOrMeta+Alt+Enter");
  await expect(nested).toHaveAttribute("data-checked", "true");
  // Only the innermost task, and no line break went in.
  await expect(item(page, "Open task")).toHaveAttribute(
    "data-checked",
    "false",
  );
  await expect(line).toHaveText("Nested task now");
  await expect(line.locator("br")).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeFocused();

  await page.keyboard.press("ControlOrMeta+z");
  await expect(nested).toHaveAttribute("data-checked", "false");
  await expect(line).toHaveText("Nested task now");
});
