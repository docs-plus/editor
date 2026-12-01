/**
 * Smart chips (LK2, search-linking §4.2a) on the library harness's links
 * view, one chip per state in the "Chips:" line: role and exact names, no
 * href and no Tab stop while editing, the current title over the stored
 * label, a click opening the card with focus never on Remove Link, Esc
 * back to the text, ⌘-click following, and axe in both themes. Runs in the
 * `library` project with the harness started.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const chips = (page: Page) => editor(page).locator(".doc-chip");
const mod = process.platform === "darwin" ? "Meta" : "Control";

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

test("each chip state has its role, exact name and no href", async ({
  page,
}) => {
  await expect(chips(page)).toHaveCount(5);
  const names = [
    "Q4 budget, document",
    "Old plan, document, in Trash",
    "Someone else's, document, not in your library",
    "Second section, section",
    "From the future, needs a newer version of TinyDocy",
  ];
  for (const [at, name] of names.entries()) {
    const chip = chips(page).nth(at);
    await expect(chip).toHaveRole("link");
    await expect(chip).toHaveAccessibleName(name);
    await expect(chip).not.toHaveAttribute("href");
    await expect(chip).not.toHaveAttribute("tabindex");
  }
  // The current title, not the stored label.
  await expect(chips(page).first()).not.toContainText("Old budget title");
  await expect(chips(page).nth(2)).toHaveAttribute(
    "data-link-state",
    "not_available",
  );
});

test("a click opens the card on its first action; Esc returns to the text", async ({
  page,
}) => {
  await chips(page).first().click();
  const card = page.locator(".doc-link-preview");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Open" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test("a Not available chip's card never acts on Enter, and Remove Link waits in ⋯", async ({
  page,
}) => {
  await chips(page).nth(2).click();
  const card = page.locator(".doc-link-preview");
  await expect(card).toBeVisible();
  // §4.5a: Not available focuses the card itself; Remove Link is in ⋯.
  await expect(card.getByRole("button", { name: "Open" })).toHaveCount(0);
  const before = await editor(page).innerHTML();
  await page.keyboard.press("Enter");
  expect(await editor(page).innerHTML()).toBe(before);
  await expect(page.getByRole("menuitem", { name: "Remove Link" })).toHaveCount(
    0,
  );
});

test("Remove Link leaves the label as text", async ({ page }) => {
  await chips(page).nth(2).click();
  await page
    .locator(".doc-link-preview")
    .getByRole("button", { name: "More link actions" })
    .click();
  await page.getByRole("menuitem", { name: "Remove Link" }).click();
  await expect(chips(page)).toHaveCount(4);
  await expect(editor(page)).toContainText("Someone else's");
});

test("⌘-click follows the chip", async ({ page }) => {
  await chips(page)
    .first()
    .click({ modifiers: [mod] });
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

test("read-only: chips are Tab stops and Enter follows", async ({ page }) => {
  await page.getByTestId("readonly-toggle").click();
  await expect(chips(page).first()).toHaveAttribute("tabindex", "0");
  await chips(page).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

for (const theme of ["light", "dark"] as const) {
  test(`axe finds nothing on the chips (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    if (theme === "dark") {
      await page.evaluate(() => document.documentElement.classList.add("dark"));
    }
    const results = await new AxeBuilder({ page })
      .include(".doc-chip")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}

test.describe("inserting chips (NEXT_PUBLIC_DOC_CHIPS on)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/?view=links&insert-chips=1");
    await expect(editor(page)).toBeVisible();
    // The caret at the end of the last paragraph ("The end.").
    await page.evaluate(() => {
      const dom = document.querySelector(
        ".h-editor .ProseMirror",
      ) as HTMLElement & {
        editor: { commands: { focus(at: string): void } };
      };
      dom.editor.commands.focus("end");
    });
    await expect(editor(page)).toBeFocused();
  });

  const picker = (page: Page) =>
    page.getByRole("combobox", { name: "Link to" }).last();
  const said = (page: Page) =>
    page.locator('body > div[role="status"]:not([id^="DndLiveRegion"])');

  test("⌘K inserts a chip by default and ⇧↵ link text", async ({ page }) => {
    await page.keyboard.press(`${mod}+k`);
    await expect(picker(page)).toBeFocused();
    const insertAs = page.getByRole("radiogroup", { name: "Insert as" });
    await expect(insertAs.getByRole("radio", { name: "Chip" })).toBeChecked();
    await picker(page).fill("q4");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveCount(6);
    await expect(chips(page).last()).toHaveAccessibleName(
      "Q4 budget, document",
    );
    await expect(editor(page)).toBeFocused();

    await page.keyboard.press(`${mod}+k`);
    await expect(picker(page)).toBeFocused();
    await picker(page).fill("q4");
    await page.keyboard.press("Shift+Enter");
    await expect(chips(page)).toHaveCount(6);
    await expect(
      editor(page).locator("p").last().locator("a", { hasText: "Q4 budget" }),
    ).toHaveCount(1);
  });

  test("a heading of another document is link text, with the reason shown", async ({
    page,
  }) => {
    await page.keyboard.press(`${mod}+k`);
    await expect(picker(page)).toBeFocused();
    await picker(page).fill("budget");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("option", { name: "Travel" })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByText("Headings in other documents insert as link text."),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveCount(5);
  });

  /** The "Chips:" line as the document holds it: text, chips as [label]. */
  const chipsLine = (page: Page) =>
    page.evaluate(() => {
      type Node = {
        isText: boolean;
        text?: string;
        textContent: string;
        type: { name: string };
        attrs: { label?: string };
        forEach(f: (child: Node) => void): void;
      };
      const dom = document.querySelector(".h-editor .ProseMirror") as
        | (HTMLElement & {
            editor: {
              state: { doc: { descendants(f: (n: Node) => unknown): void } };
            };
          })
        | null;
      let out = "";
      dom?.editor.state.doc.descendants((node) => {
        if (node.type.name !== "paragraph") return true;
        if (!node.textContent.startsWith("Chips:")) return false;
        node.forEach((child) => {
          out += child.isText ? child.text : `[${child.attrs.label}]`;
        });
        return false;
      });
      return out;
    });

  test("Turn into Link and Turn into Chip convert in place", async ({
    page,
  }) => {
    const before = await chipsLine(page);
    expect(before).toMatch(/^Chips: \[Old budget title\], \[/);
    const more = () =>
      page
        .locator(".doc-link-preview")
        .getByRole("button", { name: "More link actions" })
        .click();
    await chips(page).first().click();
    await more();
    await page.getByRole("menuitem", { name: "Turn into Link" }).click();
    await expect(chips(page)).toHaveCount(4);
    await expect(said(page)).toContainText("Changed to text link: Q4 budget.");
    const link = editor(page)
      .locator("p", { hasText: "Chips:" })
      .locator("a")
      .first();
    await link.click();
    await more();
    await page.getByRole("menuitem", { name: "Turn into Chip" }).click();
    await expect(chips(page)).toHaveCount(5);
    await expect(said(page)).toContainText("Changed to chip: Q4 budget.");
    // No space added before the comma: the text around it is unchanged.
    expect(await chipsLine(page)).toBe(
      before.replace("[Old budget title]", "[Q4 budget]"),
    );
  });

  test("Backspace removes a chip in one press and says so", async ({
    page,
  }) => {
    await page.keyboard.press(`${mod}+k`);
    await expect(picker(page)).toBeFocused();
    await picker(page).fill("q4");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveCount(6);
    // The picker hands focus back a moment after it closes.
    await expect(editor(page)).toBeFocused();
    // The space after the chip, then the chip itself.
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expect(chips(page)).toHaveCount(5);
    await expect(said(page)).toContainText("Deleted link to Q4 budget.");
  });
});

for (const theme of ["light", "dark"] as const) {
  test(`axe finds nothing in the picker's Insert as (${theme})`, async ({
    page,
  }) => {
    await page.goto("/?view=links&insert-chips=1");
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    if (theme === "dark") {
      await page.evaluate(() => document.documentElement.classList.add("dark"));
    }
    await page.evaluate(() => {
      const dom = document.querySelector(
        ".h-editor .ProseMirror",
      ) as HTMLElement & {
        editor: { commands: { focus(at: string): void } };
      };
      dom.editor.commands.focus("end");
    });
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press(`${mod}+k`);
    await page.getByRole("combobox", { name: "Link to" }).last().fill("q4");
    const results = await new AxeBuilder({ page })
      .include(".doc-link-picker")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
