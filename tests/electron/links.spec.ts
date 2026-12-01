/**
 * Document links in the packaged app (LK2 wires the production host, Q8):
 * ⌘K inserts a link to another library document, ⌘-click follows it, Back
 * (⌘[ / Alt+←) returns with the caret in the link, the heading step lists
 * a closed document's headings from `index.docHeadings`, a heading link
 * lands on its heading, Copy Link to Document copies HTML a paste turns
 * into a link, and nothing reaches the external opener.
 */
import { expect, type Page, test } from "@playwright/test";

import { diagnostics, firstPage, type Launched, launch } from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

const EDITOR = '.tiptap[contenteditable="true"]';
const MAC = process.platform === "darwin";
const BACK = MAC ? "Meta+BracketLeft" : "Alt+ArrowLeft";

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
/** The open picker (a closing one may still be leaving the DOM). */
const picker = (page: Page) =>
  page.getByRole("combobox", { name: "Link to" }).last();

async function invoke<T>(page: Page, channel: string, args: unknown) {
  return page.evaluate(
    async ({ channel, args }) => {
      const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
      const answer = await t.invoke(channel, args);
      if (!answer.ok) throw new Error(answer.error?.code);
      return answer.value;
    },
    { channel, args },
  ) as Promise<T>;
}

async function docId(page: Page, title: string): Promise<string> {
  let id = "";
  await expect
    .poll(async () => {
      const { docs } = await invoke<{ docs: { id: string; title: string }[] }>(
        page,
        "index.sidebar",
        {},
      );
      id = docs.find((doc) => doc.title === title)?.id ?? "";
      return id;
    })
    .not.toBe("");
  return id;
}

/** The text of the link the caret (or focus) is in, if any. */
const caretLink = (page: Page) =>
  page.evaluate(() => {
    const node = window.getSelection()?.anchorNode ?? null;
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest("a")?.textContent ?? null;
  });

test("⌘K links another document; following it and Back return to the link", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // The target: a title and a section.
  await titleHeading(page).click();
  await page.keyboard.type("Travel plan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Intro.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Trains");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Book early.");
  const target = await docId(page, "Travel plan");
  // The source, with a link to the whole target from ⌘K.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Notes");
  await page.keyboard.press("Enter");
  // The target closes a second after the switch (its handle's release);
  // the next library change wakes the derive queue, which reads documents
  // no editor has open.
  await page.waitForTimeout(1_500);
  await page.keyboard.type("See ");
  // Its headings reach `doc_headings`.
  await expect
    .poll(
      async () =>
        (
          await invoke<{ text: string }[]>(page, "index.docHeadings", {
            id: target,
          })
        ).map((h) => h.text),
      { timeout: 30_000 },
    )
    .toEqual(["Travel plan", "Trains"]);

  await page.keyboard.press("ControlOrMeta+k");
  await expect(picker(page)).toBeFocused();
  await page.keyboard.type("travel");
  await expect(
    page.getByRole("option", { name: /^Travel plan/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const link = page.locator(`${EDITOR} a`, { hasText: "Travel plan" });
  await expect(link).toHaveCount(1);
  expect(await link.getAttribute("href")).toMatch(
    /^tinydocy:doc\/[0-9a-f]{32}$/,
  );
  // The caret is back in the text, right after the link; the first-time
  // notice is announced, never focused.
  await expect(page.locator(EDITOR).first()).toBeFocused();

  // And to its section, through the heading step.
  await page.keyboard.type(" and ");
  await expect(link.locator("xpath=..")).toHaveText(/^See Travel plan and\s*$/);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(picker(page)).toBeFocused();
  await page.keyboard.type("travel");
  // Tab steps into the highlighted row's headings: wait for that row.
  await expect(
    page.getByRole("option", { name: /^Travel plan/ }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("option")).toHaveText([
    "Whole document",
    "Trains",
  ]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const section = page.locator(`${EDITOR} a`, {
    hasText: "Travel plan › Trains",
  });
  await expect(section).toHaveCount(1);

  // ⌘-click follows into the target, at the section.
  await section.click({ modifiers: ["ControlOrMeta"] });
  await expect(titleHeading(page)).toHaveText("Travel plan", {
    timeout: 15_000,
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode ?? null;
        const element = node instanceof Element ? node : node?.parentElement;
        return element?.closest("h2")?.textContent ?? null;
      }),
    )
    .toBe("Trains");

  // Back returns to the source with the caret in the link it left from.
  await page.keyboard.press(BACK);
  await expect(titleHeading(page)).toHaveText("Notes", { timeout: 15_000 });
  await expect.poll(() => caretLink(page)).toBe("Travel plan › Trains");

  // `[[` (LK3) links from the text, with the menu under the caret.
  await page.keyboard.press("End");
  await page.keyboard.type(" [[trav");
  await expect(
    page.locator(".doc-link-trigger [role=option]").first(),
  ).toHaveText(/^Travel plan/);
  await page.keyboard.press("Enter");
  await expect(
    page.locator(`${EDITOR} a[href^="tinydocy:doc/"]`, {
      hasText: /^Travel plan$/,
    }),
  ).toHaveCount(2);

  // Nothing went to the system browser.
  const events = await diagnostics(current.app);
  expect(events.filter((e) => e.event === "external_open")).toEqual([]);
});

test("Copy Link to Document copies a link that pastes as a link", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Budget");
  const budget = await docId(page, "Budget");
  await page.keyboard.press("ControlOrMeta+n");
  await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
  await titleHeading(page).click();
  await page.keyboard.type("Plan");
  await page.keyboard.press("Enter");

  // The window's index has the title too (the row shows it).
  const row = tree(page).locator(`[role="treeitem"][data-key="doc:${budget}"]`);
  await expect(row).toContainText("Budget", { timeout: 15_000 });
  await row.locator(".lib-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Link to Document" }).click();
  // The plain-text flavour is the href; the HTML one makes the paste a link.
  // The copy is written after the menu closes: poll until it lands.
  const readText = () =>
    (current as Launched).app.evaluate(({ clipboard }) =>
      (clipboard as unknown as { readText(): Promise<string> }).readText(),
    );
  await expect.poll(readText).toMatch(/^tinydocy:doc\/[0-9a-f]{32}$/);
  const text = await readText();

  // The clipboard's HTML, pasted as the editor would paste it (a hidden
  // window has no Edit menu to run ⌘V's native paste).
  // Electron 45's clipboard in main is the async ClipboardItem API.
  const html = await current.app.evaluate(async ({ clipboard }) => {
    const [item] = await (
      clipboard as unknown as {
        read(): Promise<{ getType(type: string): Promise<Blob> }[]>;
      }
    ).read();
    return (await item.getType("text/html")).text();
  });
  expect(html).toMatch(/<a href="tinydocy:doc\/[0-9a-f]{32}">Budget<\/a>/);
  await page.locator(`${EDITOR} p`).last().click();
  await page.evaluate((markup) => {
    const dom = document.querySelector(".tiptap.ProseMirror") as HTMLElement & {
      editor?: { view: { pasteHTML(html: string): boolean } };
    };
    dom.editor?.view.pasteHTML(markup);
  }, html);
  await expect(
    page.locator(`${EDITOR} a[href^="tinydocy:doc/"]`, { hasText: "Budget" }),
  ).toHaveCount(1);
});
