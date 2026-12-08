/**
 * The interface text of the web editor's surfaces, for the i18n specs
 * (languages design §8.2): `i18n-english.spec.ts` pins the English to a
 * snapshot taken before the L2 sweep (the sweep must not change a byte),
 * and `i18n-pseudo.spec.ts` checks that swept surfaces render in `en-XA`.
 *
 * Each surface is opened the same way in every locale and named by what
 * holds it, never by its (translated) text: a row menu by its toolbar
 * group and its place in that group (`style-0`, `color-2`), a submenu by
 * its place in that menu (`more-0>1`), so a button added elsewhere renames
 * nothing.
 */
import { expect, type Page } from "@playwright/test";

import { EditorPage } from "./editor-page";
import { openPalette } from "./palette";

/** Attributes whose value people read or hear. */
const ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-placeholder",
  "aria-valuetext",
  "title",
  "placeholder",
  "alt",
];

/** A fixed identity, so the presence chip reads the same every run. */
const FIXED_USER = JSON.stringify({ name: "Ada Lovelace", color: "#64B5F6" });

/** Open popups: menus, popovers, dialogs, listboxes and the find bar. */
const POPUPS = [
  '[role="menu"]',
  '[role="dialog"]',
  '[role="listbox"]',
  '[role="search"]',
  "[data-smart-bubble]",
].join(",");

/**
 * Text and attribute values under `selector` (every match, outside the
 * document's own text), as sorted unique `text:…` / `<attribute>:…` rows.
 */
export function collectStrings(
  page: Page,
  selector: string,
): Promise<string[]> {
  return page.evaluate(
    ({ selector, attributes }) => {
      const rows = new Set<string>();
      const clean = (text: string) => text.replace(/\s+/g, " ").trim();
      const add = (kind: string, value: string | null) => {
        const text = clean(value ?? "");
        if (/\p{L}/u.test(text)) rows.add(`${kind}:${text}`);
      };
      const skip = (node: Node) =>
        (node instanceof Element ? node : node.parentElement)?.closest(
          ".tiptap, script, style, nextjs-portal",
        );
      for (const root of document.querySelectorAll(selector)) {
        const walker = document.createTreeWalker(
          root,
          NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        );
        for (let node: Node | null = root; node; node = walker.nextNode()) {
          if (skip(node)) continue;
          if (node.nodeType === Node.TEXT_NODE) {
            // Adjacent text nodes read as one ("Up to ", "40", " characters"
            // in JSX, one string from t()): only the first of a run reads.
            if (node.previousSibling?.nodeType === Node.TEXT_NODE) continue;
            let text = "";
            for (
              let run: Node | null = node;
              run?.nodeType === Node.TEXT_NODE;
              run = run.nextSibling
            ) {
              text += run.textContent ?? "";
            }
            add("text", text);
          } else {
            for (const name of attributes) {
              add(name, (node as Element).getAttribute(name));
            }
          }
        }
      }
      return [...rows].sort();
    },
    { selector, attributes: ATTRIBUTES },
  );
}

/**
 * {@link collectStrings} once the surface stops changing: lazy menu bodies
 * and their sections (Your formats) arrive a little after the menu opens,
 * later on a busy machine, so it waits for 800 ms without a change, and
 * at most 3 s, so every surface fits the test's timeout.
 */
async function collectStable(page: Page, selector: string): Promise<string[]> {
  let last = await collectStrings(page, selector);
  let still = 0;
  for (let i = 0; i < 30 && still < 8; i++) {
    await page.waitForTimeout(100);
    const next = await collectStrings(page, selector);
    still = JSON.stringify(next) === JSON.stringify(last) ? still + 1 : 0;
    last = next;
  }
  return last;
}

/** Settles a frame pair, so lazy menus and popovers finish rendering. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

async function closePopups(page: Page) {
  for (let i = 0; i < 3; i++) {
    if ((await page.locator(POPUPS).count()) === 0) return;
    await page.keyboard.press("Escape");
    await settle(page);
  }
}

/** Opens a fresh document at desktop width, in `lang` when given. */
export async function openStringsDoc(
  page: Page,
  lang?: string,
): Promise<EditorPage> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript((user: string) => {
    localStorage.setItem("tinydocy-user", user);
  }, FIXED_USER);
  const editor = new EditorPage(page);
  await editor.goto(undefined, { lang });
  await editor.waitForSync();
  await page.evaluate(() => {
    window.__tiptap_editor?.commands.setContent({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Doc" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Some words here" }],
        },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Part" }],
        },
        { type: "paragraph" },
      ],
    });
  });
  await settle(page);
  return editor;
}

/** The caret at the end of the document's last (empty) paragraph. */
const caretInLastParagraph = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    const end = editor.state.doc.content.size - 1;
    editor.chain().focus().setTextSelection(end).run();
  });

/** "Some words" in the first paragraph, selected. */
const selectWords = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    const start = (editor.state.doc.firstChild?.nodeSize ?? 0) + 1;
    editor
      .chain()
      .focus()
      .setTextSelection({ from: start, to: start + 10 })
      .run();
  });

const ROW = '[role="toolbar"]';
const ROW_TRIGGERS = `${ROW} [aria-haspopup]`;

/**
 * Stable names for the row's menu triggers, in DOM order: the toolbar
 * group (`data-toolbar-group`) and the trigger's place in it.
 */
const rowTriggerNames = (page: Page) =>
  page.evaluate((selector) => {
    const seen = new Map<string, number>();
    return [...document.querySelectorAll(selector)].map((trigger) => {
      const group =
        trigger
          .closest("[data-toolbar-group]")
          ?.getAttribute("data-toolbar-group") ?? "row";
      const index = seen.get(group) ?? 0;
      seen.set(group, index + 1);
      return `${group}-${index}`;
    });
  }, ROW_TRIGGERS);

/** Each visible row menu and popover, and the submenus inside it. */
async function captureRowMenus(
  page: Page,
  prefix: string,
  out: Record<string, string[]>,
): Promise<void> {
  const triggers = page.locator(ROW_TRIGGERS);
  const names = await rowTriggerNames(page);
  for (const [i, name] of names.entries()) {
    const trigger = triggers.nth(i);
    if (!(await trigger.isVisible())) continue;
    await caretInLastParagraph(page);
    await trigger.click({ timeout: 5_000 });
    await expect(page.locator(POPUPS).first()).toBeVisible();
    await settle(page);
    out[`${prefix}:${name}`] = await collectStable(page, POPUPS);
    const subs = page.locator(
      `[role="menu"] [role="menuitem"][aria-haspopup="menu"]`,
    );
    const subCount = await subs.count();
    for (let j = 0; j < subCount; j++) {
      const sub = subs.nth(j);
      if (!(await sub.isVisible())) continue;
      // By keyboard, so the open submenu never covers the next item. An
      // item that opens a dialog instead (More colours) has none to read.
      await sub.focus();
      await page.keyboard.press("ArrowRight");
      const opened = await expect(page.locator('[role="menu"]'))
        .toHaveCount(2, { timeout: 1_500 })
        .then(() => true)
        .catch(() => false);
      if (!opened) continue;
      await settle(page);
      out[`${prefix}:${name}>${j}`] = await collectStable(
        page,
        '[role="menu"]',
      );
      // Back to the parent menu, so the next item isn't under the submenu.
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator('[role="menu"]')).toHaveCount(1);
    }
    await closePopups(page);
  }
}

/**
 * Every surface's strings: the page itself, the tab strip and the outline,
 * each row menu, popover and submenu at a wide and a narrow width (where
 * the collapse ladder's menus show), the palette, the "/" menu, the
 * selection bubble, the find bar, the filter bar, Recently closed and, on
 * /privacy, the analytics choice.
 */
export async function captureSurfaces(
  page: Page,
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  // The caret on the empty last line, which shows the "+" beside it.
  await page.mouse.move(0, 0);
  await caretInLastParagraph(page);
  await expect(page.locator("[data-empty-line-plus]")).toBeVisible({
    timeout: 15_000,
  });
  out.page = await collectStable(page, "body");
  out.tabs = await collectStable(page, '[role="tablist"]');
  await expect(page.locator(".outline-panel")).toBeVisible();
  out.outline = await collectStable(page, ".outline-panel");
  await captureRowMenus(page, "wide", out);
  await page.setViewportSize({ width: 820, height: 900 });
  await caretInLastParagraph(page);
  await expect(page.locator("[data-empty-line-plus]")).toBeVisible({
    timeout: 15_000,
  });
  out["narrow-page"] = await collectStable(page, "body");
  await captureRowMenus(page, "narrow", out);
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  await caretInLastParagraph(page);
  await openPalette(page);
  await expect(page.locator("[data-command-palette]")).toBeVisible();
  await settle(page);
  out.palette = await collectStable(page, "[data-command-palette]");
  await closePopups(page);

  await caretInLastParagraph(page);
  await page.keyboard.type("/");
  await expect(page.locator("[data-slash-menu]")).toBeVisible();
  await settle(page);
  out.slash = await collectStable(page, "[data-slash-menu]");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");

  await selectWords(page);
  await expect(page.locator("[data-smart-bubble]")).toBeVisible();
  await settle(page);
  out.bubble = await collectStable(page, "[data-smart-bubble]");
  await closePopups(page);

  await caretInLastParagraph(page);
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator('[role="search"]')).toBeVisible();
  await settle(page);
  out.find = await collectStable(page, '[role="search"]');
  await closePopups(page);

  // By its shortcut and role, never by a (translated) name.
  await caretInLastParagraph(page);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator('[role="search"]')).toBeVisible();
  await settle(page);
  out.filter = await collectStable(page, '[role="search"]');
  await closePopups(page);

  await page.locator(".tab-bar-recently-closed").click();
  await expect(page.locator('[role="menu"]')).toBeVisible();
  out.recentlyClosed = await collectStable(page, '[role="menu"]');
  await closePopups(page);

  // Last: it leaves the editor. The analytics choice lives on /privacy,
  // right before the Contact heading; it is marked here, not in the app.
  await page.goto("/privacy");
  await page.locator("main h2", { hasText: "Contact" }).waitFor();
  await page.evaluate(() => {
    const contact = [...document.querySelectorAll("main h2")].find(
      (heading) => heading.textContent === "Contact",
    );
    contact?.previousElementSibling?.setAttribute("data-i18n-capture", "");
  });
  out.consent = await collectStable(page, "[data-i18n-capture]");

  return out;
}
