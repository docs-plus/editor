/**
 * The link card (LK4, search-linking §4.5 and §4.5a) on the library
 * harness's links view: the hover card's WCAG 1.4.13 behaviour (hoverable,
 * persistent, dismissible; never on focus), Mod-hover while editing, no
 * network, the preview dialog's keys and ⋯ menu, and the card's edits.
 * Runs in the `library` project with the harness started.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const linkTo = (page: Page, text: string) =>
  editor(page).locator("a", { hasText: text }).first();
const hoverCard = (page: Page) =>
  page.locator(".hyperlink-hovercard .doc-link-card");
const dialogCard = (page: Page) => page.locator(".doc-link-preview");
const MOD = process.platform === "darwin" ? "Meta" : "Control";

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

async function readOnly(page: Page) {
  await page.getByTestId("readonly-toggle").click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
}

/** Puts the pointer on the link's centre, in two steps (real movement). */
async function pointAt(page: Page, link: Locator) {
  const box = await link.boundingBox();
  if (!box) throw new Error("no link box");
  const x = box.x + box.width / 2 + 6;
  const y = box.y + box.height / 2;
  await page.mouse.move(x - 2, y);
  await page.mouse.move(x, y);
  return { x, y, box };
}

async function settled(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
}

test("hover: opens after the delay, survives the gap and the open ⋯ menu, closes after leaving", async ({
  page,
}) => {
  await readOnly(page);
  const card = hoverCard(page);
  const { x, box } = await pointAt(page, linkTo(page, "Q4 budget"));
  // Not before the extension's delay.
  await page.waitForTimeout(250);
  await expect(card).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Q4 budget");
  await expect(card).toContainText("Work");
  await expect(card).toContainText("Edited 12 Nov");
  await expect(card.locator(".doc-link-card-snippet")).toContainText(
    "Travel, hiring and tooling",
  );
  await expect(card).not.toContainText(/tinydocy:|[0-9a-f]{32}/);
  await settled(page);

  // Hoverable: cross the 6px gap into the card in small steps.
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("no card box");
  for (let y = box.y + box.height; y <= cardBox.y + 10; y += 3) {
    await page.mouse.move(x, y);
  }
  await page.waitForTimeout(500);
  await expect(card).toBeVisible();

  // Persistent while the pointer is on its open ⋯ menu.
  await card.getByRole("button", { name: "More link actions" }).click();
  const menu = card.getByRole("menu");
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitem", { name: "Open in New Tab" });
  await item.hover();
  await page.waitForTimeout(600);
  await expect(card).toBeVisible();

  // Leaving both closes it.
  await page.mouse.move(5, 600);
  await expect(card).toHaveCount(0);
});

test("hover: Esc dismisses without moving the pointer; focus never opens it", async ({
  page,
}) => {
  await readOnly(page);
  const card = hoverCard(page);
  await pointAt(page, linkTo(page, "Q4 budget"));
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  await page.mouse.move(5, 600);
  await linkTo(page, "Old plan").focus();
  await page.waitForTimeout(900);
  await expect(card).toHaveCount(0);
});

test("hover: no card for web links, and no network for document links", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await readOnly(page);
  await pointAt(page, linkTo(page, "example.com"));
  await page.waitForTimeout(900);
  await expect(hoverCard(page)).toHaveCount(0);
  await page.mouse.move(5, 600);
  await pointAt(page, linkTo(page, "Old plan"));
  await expect(hoverCard(page)).toContainText("In Trash");
  await expect(hoverCard(page)).toContainText("Edited 2 Oct 2025");
  expect(requests).toEqual([]);
});

test("hover while editing needs Mod, pressed before or after the pointer arrives", async ({
  page,
}) => {
  const card = hoverCard(page);
  const { x, y } = await pointAt(page, linkTo(page, "Q4 budget"));
  await page.waitForTimeout(900);
  await expect(card).toHaveCount(0);
  // Mod pressed after the hover started: the next move re-arms it.
  await page.keyboard.down(MOD);
  await page.mouse.move(x + 2, y);
  await expect(card).toBeVisible();
  await page.keyboard.up(MOD);
  await page.mouse.move(5, 600);
  await expect(card).toHaveCount(0);
  // Mod held first, then the hover.
  await page.keyboard.down(MOD);
  await pointAt(page, linkTo(page, "Old plan"));
  await expect(card).toContainText("Old plan");
  await page.keyboard.up(MOD);
});

test("the hover card's Use Current Title rewrites the hovered link", async ({
  page,
}) => {
  const link = linkTo(page, "Q4 budget › Travel");
  await page.keyboard.down(MOD);
  await pointAt(page, link);
  const card = hoverCard(page);
  await expect(card).toContainText("Travel");
  await page.keyboard.up(MOD);
  await settled(page);
  await card.getByRole("button", { name: "More link actions" }).click();
  await card.getByRole("menuitem", { name: "Use Current Title" }).click();
  await expect(card).toHaveCount(0);
  // Focus was in the card's menu: it goes back to the editor, never to
  // <body>, so the next keystroke lands in the document.
  await expect(editor(page)).toBeFocused();
  // The heading's current text, still a link to the same place.
  const rewritten = editor(page).locator("a", { hasText: /^Travel$/ });
  await expect(rewritten).toHaveCount(1);
  await expect(rewritten).toHaveAttribute("href", /#/);
});

test("the hover card's Restore brings a document back from the Trash", async ({
  page,
}) => {
  const icon = linkTo(page, "Old plan").locator(".doc-link-icon");
  await expect(icon).toHaveAttribute("data-link-state", "in_trash");
  await page.keyboard.down(MOD);
  await pointAt(page, linkTo(page, "Old plan"));
  const card = hoverCard(page);
  await expect(card).toContainText("In Trash");
  await page.keyboard.up(MOD);
  await settled(page);
  await card.getByRole("button", { name: "More link actions" }).click();
  await card.getByRole("menuitem", { name: "Restore" }).click();
  await expect(icon).toHaveAttribute("data-link-state", "resolves");
});

/** Puts the caret inside the link, from the keyboard side. */
async function caretInto(page: Page, text: string) {
  const box = await linkTo(page, text).boundingBox();
  if (!box) throw new Error(`no link "${text}"`);
  await page.mouse.click(box.x + box.width + 40, box.y + box.height / 2);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const dom = document.querySelector(".h-editor .ProseMirror");
        const ed = (dom as { editor?: { isActive(n: string): boolean } })
          ?.editor;
        return ed?.isActive("hyperlink") ?? false;
      }),
    )
    .toBe(true);
}

test("Mod-K: Open, Copy Link, ⋯ in Tab order; the menu's keys; Esc peels one layer", async ({
  page,
}) => {
  await caretInto(page, "Q4 budget");
  await page.keyboard.press("ControlOrMeta+k");
  const card = dialogCard(page);
  const focused = page.locator(":focus");
  await expect(card).toBeVisible();
  await expect(focused).toHaveText("Open");
  await page.keyboard.press("Tab");
  await expect(focused).toHaveAttribute("aria-label", "Copy Link");
  await page.keyboard.press("Tab");
  const more = card.getByRole("button", { name: "More link actions" });
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  const menu = card.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(focused).toHaveText("Open in New Tab");
  await page.keyboard.press("ArrowUp");
  await expect(focused).toHaveText("Remove Link");
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveText("Open in New Tab");
  await page.keyboard.press("End");
  await expect(focused).toHaveText("Remove Link");

  // Esc closes only the menu.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await expect(card).toBeVisible();

  // Tab leaves the open menu and moves on (the dialog wraps to Open).
  await page.keyboard.press("ArrowDown");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(menu).toBeHidden();
  await expect(focused).toHaveText("Open");

  // The next Esc closes the card; the caret is back in the link.
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode ?? null;
        const el = node instanceof Element ? node : node?.parentElement;
        return el?.closest("a")?.textContent ?? null;
      }),
    )
    .toContain("Q4 budget");
});

test("a not-available card never focuses Remove Link, by keyboard or click", async ({
  page,
}) => {
  await caretInto(page, "Someone else's");
  await page.keyboard.press("ControlOrMeta+k");
  const card = dialogCard(page);
  await expect(card).toBeFocused();
  const active = () =>
    page.evaluate(() => document.activeElement?.textContent ?? "");
  expect(await active()).not.toBe("Remove Link");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  await linkTo(page, "Someone else's").click();
  await expect(card).toBeVisible();
  expect(await active()).not.toBe("Remove Link");
  // Remove Link takes three deliberate steps: Tab to ⋯, Enter, Enter.
  // Once the card has entered, as a person would see it.
  await settled(page);
  await card.focus();
  await expect(card).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    card.getByRole("button", { name: "More link actions" }),
  ).toBeFocused();
});
