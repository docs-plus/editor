/**
 * Presence (P4.7; details spec §8.2, plan P4.7 and its test row) in the
 * sandbox, two browsers on one document. Presence lands dark: the sandbox
 * shows it only with `NEXT_PUBLIC_PRESENCE=1`, or in `next dev` when a test
 * sets `window.__TINYDOCY_PRESENCE`, as this one does.
 *
 * - B appears in A's avatar row; the People list says "Names aren't
 *   verified." and Go to scrolls A to B's caret (A's own caret stays put).
 * - B's caret moving changes nothing in A's bar (the coarse store).
 * - A name sent straight into awareness (past B's own checks) is cleaned
 *   with the F2 rules and shown as text; a viewer mark a client sets on
 *   itself outside a share is dropped by the server.
 *
 * `PRESENCE_SHOTS=<dir>` saves the design-review screenshots (light, dark,
 * 1280 and 390 px wide).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { type Browser, expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

test.describe.configure({ retries: 1 });
test.setTimeout(120_000);

type Caret = {
  options: {
    provider: {
      awareness: {
        setLocalStateField(field: string, value: unknown): void;
      };
    };
  };
};

async function open(
  browser: Browser,
  docId: string,
  who: string,
  identity: { name: string; color: string },
  colorScheme: "light" | "dark" = "light",
  width = 1280,
) {
  const context = await browser.newContext({
    colorScheme,
    viewport: { width, height: 800 },
  });
  const page = await context.newPage();
  await page.addInitScript(
    ({ token, user, theme }) => {
      (window as { __HOCUS_TOKEN?: string }).__HOCUS_TOKEN = token;
      (window as { __TINYDOCY_PRESENCE?: boolean }).__TINYDOCY_PRESENCE = true;
      localStorage.setItem("tinydocy-user", JSON.stringify(user));
      localStorage.setItem("tinydocy-theme", theme);
    },
    { token: `${who}-${docId}`, user: identity, theme: colorScheme },
  );
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  return { context, page, editor };
}

/** Sets a field of this page's own awareness state, as any client could. */
const setAwareness = (page: Page, field: string, value: unknown) =>
  page.evaluate(
    ({ field, value }) => {
      const caret = window.__tiptap_editor?.extensionManager.extensions.find(
        (extension) => extension.name === "collaborationCaret",
      ) as unknown as Caret | undefined;
      caret?.options.provider.awareness.setLocalStateField(field, value);
    },
    { field, value },
  );

test("A sees B, reads the People list and goes to B's caret", async ({
  browser,
}) => {
  const docId = `presence-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const a = await open(browser, docId, "a", { name: "Ana", color: "#E57373" });
  const b = await open(browser, docId, "b", { name: "Bea", color: "#64B5F6" });
  try {
    // A long document, B's caret at its end; A stays at the top.
    await b.page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      const paragraphs = Array.from(
        { length: 80 },
        (_, i) => `<p>Paragraph ${i + 1} of a long document.</p>`,
      ).join("");
      editor.chain().focus("end").insertContent(paragraphs).run();
      editor.commands.focus("end");
    });
    await expect(a.page.locator(".tiptap p").nth(79)).toContainText(
      "Paragraph 80",
      { timeout: 15_000 },
    );

    const row = a.page.locator(".presence-row");
    await expect(row).toHaveAttribute(
      "aria-label",
      "1 other person here: Bea. Show people",
      { timeout: 15_000 },
    );
    await expect(row.locator(".presence-avatar")).toHaveText(["B"]);

    // B types: its caret moves, and A's bar doesn't change at all.
    await a.page.evaluate(() => {
      const bar = document.querySelector("[data-presence]");
      const w = window as { __presenceMutations?: number };
      w.__presenceMutations = 0;
      if (bar)
        new MutationObserver((records) => {
          w.__presenceMutations = (w.__presenceMutations ?? 0) + records.length;
        }).observe(bar, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
    });
    await b.page.keyboard.type(" and more", { delay: 20 });
    await expect(a.page.locator(".tiptap")).toContainText("and more");
    expect(
      await a.page.evaluate(
        () => (window as { __presenceMutations?: number }).__presenceMutations,
      ),
    ).toBe(0);

    // The People list, then Go to.
    await row.click();
    const list = a.page.locator(".presence-popover");
    await expect(list).toContainText("Names aren't verified.");
    await expect(list.locator(".presence-name")).toHaveText([
      "Ana (you)",
      "Bea",
    ]);
    const caret = a.page.locator(".collaboration-carets__caret");
    await expect(caret).toHaveCount(1);
    // The caret carries B's name (it was broadcast as null before P4.7).
    await expect(caret.locator(".collaboration-carets__label")).toHaveText(
      "Bea",
    );
    const inView = () =>
      caret.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      });
    expect(await inView()).toBe(false);
    const selectionBefore = await a.page.evaluate(
      () => window.__tiptap_editor?.state.selection.from,
    );
    await list.getByRole("button", { name: "Go to Bea" }).click();
    await expect.poll(inView, { timeout: 5_000 }).toBe(true);
    // Go to moves the view, never A's own caret.
    expect(
      await a.page.evaluate(() => window.__tiptap_editor?.state.selection.from),
    ).toBe(selectionBefore);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("names from awareness are cleaned (F2) and shown as text; a self-set viewer mark is dropped", async ({
  browser,
}) => {
  const docId = `presence-x-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const a = await open(browser, docId, "a", { name: "Ana", color: "#E57373" });
  const b = await open(browser, docId, "b", { name: "Bea", color: "#64B5F6" });
  try {
    await expect(a.page.locator(".presence-row")).toBeVisible({
      timeout: 15_000,
    });
    // Straight into awareness: past B's own identity checks.
    await setAwareness(b.page, "user", {
      name: "‮evil\u0007 <img src=x onerror=alert(1)>",
      color: "red; background:url(x)",
    });
    await a.page.locator(".presence-row").click();
    const list = a.page.locator(".presence-popover");
    // Override and bell gone, cut to 32 graphemes, and text, not markup.
    await expect(list.locator(".presence-name").nth(1)).toHaveText(
      "evil <img src=x onerror=alert(1)",
    );
    expect(await list.locator("img").count()).toBe(0);
    // An unknown colour draws grey.
    await expect(list.locator(".presence-avatar").nth(1)).toHaveCSS(
      "background-color",
      "rgb(158, 158, 158)",
    );

    // `viewer` is the server's: a client marking itself a viewer outside a
    // share is still an editor (the guard deletes the field). Rendering a
    // real viewer is the unit tests'.
    await setAwareness(b.page, "viewer", true);
    await setAwareness(b.page, "cursor", null);
    await setAwareness(b.page, "user", { name: "Bea", color: "#64B5F6" });
    await expect(list.locator(".presence-name").nth(1)).toHaveText("Bea");
    await expect(list.locator(".presence-person").nth(1)).not.toContainText(
      "Viewer",
    );
    await expect(list.getByRole("button", { name: "Go to Bea" })).toHaveCount(
      1,
    );
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("phones: one avatar and a count open the People sheet; Go to closes it (M26)", async ({
  browser,
}) => {
  const docId = `presence-phone-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const a = await open(
    browser,
    docId,
    "a",
    { name: "Ana", color: "#E57373" },
    "light",
    390,
  );
  const b = await open(browser, docId, "b", { name: "Bea", color: "#64B5F6" });
  const c = await open(browser, docId, "c", { name: "Cy", color: "#81C784" });
  try {
    await b.page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      const paragraphs = Array.from(
        { length: 80 },
        (_, i) => `<p>Paragraph ${i + 1} of a long document.</p>`,
      ).join("");
      editor.chain().focus("end").insertContent(paragraphs).run();
      editor.commands.focus("end");
    });
    const row = a.page.locator(".presence-row");
    await expect(row).toHaveAttribute("aria-label", /^2 other people here/, {
      timeout: 15_000,
    });
    // Collapsed: one avatar and "+1", a 44 px target.
    await expect(row.locator(".presence-avatar")).toHaveCount(1);
    await expect(row.locator(".presence-more")).toHaveText("+1");
    const box = await row.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    await row.click();
    const sheet = a.page.locator(".presence-sheet");
    await expect(sheet).toBeVisible();
    await expect(a.page.locator(".presence-popover")).toHaveCount(0);
    await expect(sheet).toContainText("Names aren't verified.");
    await expect(sheet.locator(".presence-name")).toHaveText([
      "Ana (you)",
      "Bea",
      "Cy",
    ]);
    const go = sheet.getByRole("button", { name: "Go to Bea" });
    const goBox = await go.boundingBox();
    expect(goBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(a.page.locator(".tiptap p").nth(79)).toContainText(
      "Paragraph 80",
      { timeout: 15_000 },
    );
    const caret = a.page
      .locator(".collaboration-carets__caret")
      .filter({ hasText: "Bea" });
    const inView = () =>
      caret.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      });
    // Bea's caret starts off-screen, so Go to has somewhere to go.
    expect(await inView()).toBe(false);
    await go.click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(inView, { timeout: 5_000 }).toBe(true);

    // Never reopens by itself (#370 review): open the sheet, then cross the
    // phone boundary and come back, and let everyone leave and someone
    // join; the sheet stays shut and the page stays usable.
    await row.click();
    await expect(sheet).toBeVisible();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await a.page.setViewportSize({ width: 1280, height: 800 });
    await expect(sheet).toHaveCount(0);
    await expect(a.page.locator(".presence-popover")).toHaveCount(0);
    await a.page.setViewportSize({ width: 390, height: 800 });
    await expect(sheet).toHaveCount(0);
    await row.click();
    await expect(sheet).toBeVisible();
    await b.context.close();
    await c.context.close();
    await expect(a.page.locator(".presence-row")).toHaveCount(0, {
      timeout: 40_000,
    });
    const d = await open(browser, docId, "d", {
      name: "Dee",
      color: "#BA68C8",
    });
    await expect(a.page.locator(".presence-row")).toBeVisible({
      timeout: 15_000,
    });
    await expect(sheet).toHaveCount(0);
    expect(
      await a.page.evaluate(
        () => (document.querySelector(".app-shell") as HTMLElement)?.inert,
      ),
    ).toBe(false);
    await d.context.close();
  } finally {
    await a.context.close();
    await b.context.close().catch(() => undefined);
    await c.context.close().catch(() => undefined);
  }
});

test("design screenshots: light, dark, 1280 and 390 px", async ({
  browser,
}) => {
  const dir = process.env.PRESENCE_SHOTS;
  test.skip(!dir, "set PRESENCE_SHOTS=<dir> to save them");
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const scheme of ["light", "dark"] as const)
    for (const width of [1280, 390]) {
      const docId = `presence-shot-${scheme}-${width}-${Date.now()}`;
      const a = await open(
        browser,
        docId,
        "a",
        { name: "Ana", color: "#E57373" },
        scheme,
        width,
      );
      const others = [];
      for (const [i, name, color] of [
        [1, "Bea", "#64B5F6"],
        [2, "مریم", "#81C784"],
        [3, "Sam", "#FFB74D"],
        [4, "Sam", "#BA68C8"],
        [5, "Ola", "#4DB6AC"],
      ] as const)
        others.push(await open(browser, docId, `p${i}`, { name, color }));
      try {
        await expect(a.page.locator(".presence-row")).toHaveAttribute(
          "aria-label",
          /^5 other people here/,
          { timeout: 20_000 },
        );
        await a.page.screenshot({
          path: join(dir, `presence-row-${scheme}-${width}.png`),
        });
        await a.page.locator(".presence-row").click();
        // Phones (M26) get the People sheet instead of the popover.
        await expect(
          a.page.locator(width < 768 ? ".presence-sheet" : ".presence-popover"),
        ).toBeVisible();
        await a.page.waitForTimeout(300);
        await a.page.screenshot({
          path: join(dir, `presence-people-${scheme}-${width}.png`),
        });
      } finally {
        await a.context.close();
        for (const other of others) await other.context.close();
      }
    }
});
