import { expect, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { paletteFocus } from "./helpers/palette";

test.describe("tabs", () => {
  test("regenerate button produces new content on Playground", async ({
    page,
  }) => {
    const ep = new EditorPage(page);
    await ep.goto();
    await ep.waitForSync();

    await page.locator(`[data-tab-id="playground"]`).click();
    await page.waitForTimeout(500);

    const jsonBefore = await ep.getEditorJSON();
    const textBefore = JSON.stringify(jsonBefore);

    const regenerateBtn = page.locator(".tab-bar-tab-regenerate");
    await regenerateBtn.click();
    await page.waitForTimeout(1000);

    const jsonAfter = await ep.getEditorJSON();
    const textAfter = JSON.stringify(jsonAfter);

    expect(textBefore).not.toEqual(textAfter);
  });

  // ⌘⇧R once also regenerated the Playground where the browser reports a
  // lowercase "r" with Shift held (Chrome on macOS). Playwright sends "R",
  // so the test also dispatches that lowercase event itself.
  test("Mod+Shift+R on the Playground aligns right and keeps the content", async ({
    page,
  }) => {
    const ep = new EditorPage(page);
    await ep.goto("playground");
    await ep.waitForSync();

    // Caret in the first paragraph with text that is not yet right-aligned
    // (the Playground document is shared, so a rerun finds earlier ones).
    const paragraphIndex = await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) return -1;
      let index = -1;
      let target = -1;
      editor.state.doc.forEach((node, offset, i) => {
        if (
          target < 0 &&
          node.type.name === "paragraph" &&
          node.textContent &&
          node.attrs.textAlign !== "right"
        ) {
          target = offset + 2;
          index = i;
        }
      });
      editor.chain().focus().setTextSelection(target).run();
      return index;
    });
    expect(paragraphIndex).toBeGreaterThan(0);
    await expect(page.locator(".tiptap")).toBeFocused();

    type Json = { attrs?: Record<string, unknown>; content?: Json[] };
    const withoutAlign = (json: Json): Json => {
      const { textAlign: _, ...attrs } = json.attrs ?? {};
      return {
        ...json,
        attrs,
        content: json.content?.map(withoutAlign),
      };
    };
    const textAlign = async () =>
      ((await ep.getEditorJSON()) as Json).content?.[paragraphIndex]?.attrs
        ?.textAlign;
    const before = JSON.stringify(
      withoutAlign((await ep.getEditorJSON()) as Json),
    );

    await page.keyboard.press("ControlOrMeta+Shift+KeyR");
    await expect.poll(textAlign).toBe("right");

    await page.evaluate(() => {
      const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
      document.querySelector(".tiptap")?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "r",
          code: "KeyR",
          shiftKey: true,
          metaKey: mac,
          ctrlKey: !mac,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    // Regenerating would replace the document within this second.
    await page.waitForTimeout(1000);

    expect(await textAlign()).toBe("right");
    expect(
      JSON.stringify(withoutAlign((await ep.getEditorJSON()) as Json)),
    ).toBe(before);
    await expect(page.locator(".tab-bar-tab-regenerate")).toHaveAccessibleName(
      "Regenerate content",
    );
  });

  // The Regenerate button is not a Tab stop and has no key, so the palette
  // is its keyboard path; other documents never list it.
  test("Alt+/ › Regenerate Playground regenerates the Playground only", async ({
    page,
  }) => {
    const ep = new EditorPage(page);
    await ep.goto();
    await ep.waitForSync();
    await ep.focusTitle();
    await page.keyboard.press("Alt+Slash");
    const search = page.getByPlaceholder("Search actions…");
    await expect(search).toBeFocused(paletteFocus);
    await page.keyboard.type("regenerate");
    await expect(
      page.getByRole("option", { name: /^Regenerate Playground/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    await ep.goto("playground");
    await ep.waitForSync();
    await ep.focusTitle();
    const before = JSON.stringify(await ep.getEditorJSON());

    await page.keyboard.press("Alt+Slash");
    await expect(search).toBeFocused(paletteFocus);
    await page.keyboard.type("regenerate");
    const option = page.getByRole("option", {
      name: /^Regenerate Playground/,
    });
    await expect(option).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-command-palette]")).toHaveCount(0);

    await expect
      .poll(async () => JSON.stringify(await ep.getEditorJSON()))
      .not.toBe(before);
  });

  test("close-all is enabled when user tabs exist", async ({ page }) => {
    const ep = new EditorPage(page);
    await ep.goto();
    await ep.waitForSync();

    const closeAllBtn = page.locator(".tab-bar-close-all");
    await expect(closeAllBtn).toBeEnabled();
  });

  test("new tab adds tab to bar", async ({ page }) => {
    const ep = new EditorPage(page);
    await ep.goto();
    await ep.waitForSync();

    const tabsBefore = page.locator(".tab-bar-tab");
    const countBefore = await tabsBefore.count();

    const newTabBtn = page.locator(".tab-bar-new");
    await newTabBtn.click();
    await page.waitForTimeout(500);

    const tabsAfter = page.locator(".tab-bar-tab");
    await expect(tabsAfter).toHaveCount(countBefore + 1);
  });

  test("create tab is blocked when cap is reached", async ({ page }) => {
    // Reaching the cap mounts an editor per tab (49 by default), which takes
    // several times longer on a loaded CI runner than locally.
    test.setTimeout(60_000);
    const ep = new EditorPage(page);
    await ep.goto();
    await ep.waitForSync();

    const newTabBtn = page.locator(".tab-bar-new");
    const tabs = page.locator(".tab-bar-tab");
    // Each click mounts a new editor, so wait for the tab it adds rather than
    // a fixed sleep: under CI load the sleeps alone pushed this test past its
    // timeout, and a click slower than the sleep ended the loop early.
    for (let i = 0; i < 60; i++) {
      if (await newTabBtn.isDisabled()) break;
      const beforeCount = await tabs.count();
      await newTabBtn.click();
      await expect(tabs).toHaveCount(beforeCount + 1);
    }

    await expect(newTabBtn).toBeDisabled();
    await expect(newTabBtn).toHaveAttribute("title", /Maximum tabs reached/);

    const cappedCount = await tabs.count();
    const cap = Number(
      (await newTabBtn.getAttribute("title"))?.match(/\((\d+)\)/)?.[1],
    );
    expect(cappedCount).toBe(cap);

    // Nothing should happen, so there is no condition to wait for.
    await page.keyboard.press("Control+t");
    await page.waitForTimeout(300);
    await expect(tabs).toHaveCount(cappedCount);
  });
});
