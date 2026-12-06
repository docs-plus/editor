import { expect, type Locator, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { type Look, lookMarker } from "./helpers/look";

/**
 * Task-list checkboxes (#500). Tiptap 3.35.1's node view visually hides
 * the span inside the checkbox label (it holds the accessible name), and
 * the input is invisible, so the box and tick are drawn on the label.
 * Runs on the chromium and firefox projects; passes on WebKit too.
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

test("a read-only editor does not toggle the task", async ({ page }) => {
  await openTasks(page);
  await page.evaluate(() => window.__tiptap_editor?.setEditable(false));
  const open = item(page, "Open task");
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
