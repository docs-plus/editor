/**
 * Markdown paste off the main thread (details spec E2, P2.12): a text paste
 * that looks like Markdown is held back, converted in the paste worker
 * (`lib/markdown/paste-worker.ts`) and inserted when it answers within
 * 150 ms; otherwise, or when the guard declines it, it pastes as plain
 * text. On `main`, 24 KB of `"*a "` kept the tab busy for 4.6 s in the
 * paste rule alone.
 *
 * Timed here: how long the paste event blocks the page, and how long
 * until the text lands. Plain-text pastes still run Tiptap's own mark
 * paste rules on the main thread, which `fix/paste-rules-quadratic` bounds.
 */
import { expect, type Page, test } from "@playwright/test";

import {
  MARKDOWN_PASTE_MAX_COST,
  MARKDOWN_PASTE_MAX_HTML_TOKENS,
  MARKDOWN_PASTE_TAG_COST,
} from "@/lib/markdown/parse";
import { budget } from "@/tests/helpers/time-budget";

import { EditorPage } from "./helpers/editor-page";

const DOC = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Paste" }],
    },
    { type: "paragraph" },
  ],
};

type Landed = {
  blockMs: number;
  decideMs: number;
  landMs: number;
  /** How long the replayed paste held the main thread (-1: no replay). */
  replayMs: number;
};

/**
 * Pastes `text` as plain text (Shift held for ⌘⇧V). Resolves once the
 * document changed, with how long the paste event blocked, how long until
 * the paste was decided (the replay through `view.pasteText`, or the event
 * itself for an immediate paste), and how long until it landed.
 */
const paste = (page: Page, value: string, shift = false) =>
  page.evaluate(
    ({ text, shift }) =>
      new Promise<Landed>((resolve, reject) => {
        const editor = window.__tiptap_editor;
        if (!editor) throw new Error("editor missing");
        editor.commands.focus("end");
        const view = editor.view;
        const before = editor.state.doc;
        let decidedAt = -1;
        let replayMs = -1;
        const replay = view.pasteText.bind(view);
        view.pasteText = (replayed, event) => {
          decidedAt = performance.now();
          view.pasteText = replay;
          const handled = replay(replayed, event);
          replayMs = performance.now() - decidedAt;
          return handled;
        };
        view.dom.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Shift", shiftKey: shift }),
        );
        const data = new DataTransfer();
        data.setData("text/plain", text);
        const started = performance.now();
        // Gecko's ClipboardEvent constructor drops `clipboardData`
        // (helpers/clipboard-event.ts): attach it as an own property.
        const pasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(pasteEvent, "clipboardData", { value: data });
        view.dom.dispatchEvent(pasteEvent);
        const blockMs = performance.now() - started;
        view.dom.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" }));
        const check = () => {
          if (editor.state.doc !== before) {
            view.pasteText = replay;
            resolve({
              blockMs,
              decideMs:
                (decidedAt < 0 ? started + blockMs : decidedAt) - started,
              landMs: performance.now() - started,
              replayMs,
            });
          } else if (performance.now() - started > 10_000) {
            reject(new Error(`nothing landed (${text.slice(0, 40)})`));
          } else setTimeout(check, 2);
        };
        check();
      }),
    { text: value, shift },
  );

const marksIn = (page: Page) =>
  page.evaluate(() => {
    const names = new Set<string>();
    window.__tiptap_editor?.state.doc.descendants((node) => {
      for (const mark of node.marks) names.add(mark.type.name);
    });
    return [...names].sort();
  });

const bodyTypes = (page: Page) =>
  page.evaluate(() =>
    (window.__tiptap_editor?.getJSON().content ?? [])
      .slice(1)
      .map((node) => node.type),
  );

const reset = (page: Page) =>
  page.evaluate((content) => {
    window.__tiptap_editor
      ?.chain()
      .setMeta("addToHistory", false)
      .setContent(content)
      .run();
  }, DOC);

/**
 * `fastestOf` (time-budget.ts) for a timed paste: pastes `text` into a
 * reset document up to three times, stopping once the timings `fit`, and
 * returns each timing's best. A quadratic shape is slow every time; a
 * scheduler pause or a GC on a loaded runner (169 ms for one 64 KiB paste
 * event on CI, about 18 ms locally) is not.
 */
async function fastestPaste(
  page: Page,
  text: string,
  fit: (landed: Landed) => boolean,
): Promise<Landed> {
  let best: Landed | null = null;
  for (let attempt = 0; attempt < 3 && !(best && fit(best)); attempt++) {
    await reset(page);
    const landed = await paste(page, text);
    best = best
      ? {
          blockMs: Math.min(best.blockMs, landed.blockMs),
          decideMs: Math.min(best.decideMs, landed.decideMs),
          landMs: Math.min(best.landMs, landed.landMs),
          replayMs: Math.min(best.replayMs, landed.replayMs),
        }
      : landed;
  }
  if (!best) throw new Error("no paste timed");
  return best;
}

async function open(page: Page) {
  const editorPage = new EditorPage(page);
  await editorPage.goto();
  await editorPage.waitForSync();
  // The rule's chunk and its worker load when the browser is first idle.
  await expect
    .poll(
      async () => {
        await reset(page);
        await paste(page, "## warm\n\n- a");
        return bodyTypes(page);
      },
      { timeout: 20_000 },
    )
    .toContain("bulletList");
  await reset(page);
}

/**
 * Shapes whose plain-text paste is quick at 8 KiB, so the whole paste must
 * land in time there.
 */
const LANDING: [string, (n: number) => string][] = [
  ["unclosed links", (n) => `**b** ${"[a](".repeat(n)}`],
  ["emails", (n) => `**b**\n\n${"a@b.c\n\n".repeat(n)}`],
  ["Http words", (n) => `**b** ${"Http ".repeat(n)}`],
  ["cell counts differ", (n) => `**b**\n\n${"a|b\n-|-|-\n".repeat(n)}`],
  ["loose task items", (n) => `**b**\n\n${"- [ ] a\n\n".repeat(n)}`],
  [
    "deep lists",
    (n) => `**b**\n\n${`${"- ".repeat(400)}a\n`.repeat(Math.ceil(n / 400))}`,
  ],
  ["unclosed <u>", (n) => `**b** ${"<u>a ".repeat(n)}`],
  ["stray </u>", (n) => `**b** ${"x </u> ".repeat(n)}`],
];

/**
 * Shapes whose plain-text paste runs Tiptap's mark paste rules, which are
 * themselves quadratic until `fix/paste-rules-quadratic` lands (at 64 KiB
 * they crash the tab on `main` too, ⌘⇧V included): only the decision is
 * timed.
 */
const DECIDING: [string, (n: number) => string][] = [
  ["unmatched *", (n) => `**b** ${"*a ".repeat(n)}`],
  ["unmatched **", (n) => `**b** ${"**a ".repeat(n)}`],
  ["unmatched ~~", (n) => `**b** ${"~~a ".repeat(n)}`],
  ["unmatched `", (n) => `**b** ${"`a ".repeat(n)}`],
  ["quoted lines", (n) => `**b**\n\n${"> *a *a *a *a\n".repeat(n)}`],
  ["pipe lines, no table", (n) => `**b**\n\n${"| *a *a\n".repeat(n)}`],
  ["paragraphs", (n) => `**b**\n\n${"a\n\n".repeat(n)}`],
  ["rules", (n) => `**b**\n\n${"---\n".repeat(n)}`],
  ["hard breaks", (n) => `**b**\n\n${"a  \n".repeat(n)}`],
];

const CAP = 64 * 1024 - 1;
const SMALL = 8 * 1024 - 1;

test.describe("Markdown paste off the main thread", () => {
  test("pathological Markdown is decided off the main thread and lands in time", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await open(page);
    for (const [name, make] of [...LANDING, ...DECIDING]) {
      const landing = LANDING.some(([other]) => other === name);
      const { blockMs, decideMs, landMs } = await fastestPaste(
        page,
        make(SMALL).slice(0, SMALL),
        (t) =>
          t.blockMs < budget(50) &&
          t.decideMs < budget(250) &&
          (!landing || t.landMs < budget(250)),
      );
      expect.soft(blockMs, `${name}: the paste event`).toBeLessThan(budget(50));
      expect.soft(decideMs, `${name}: decided`).toBeLessThan(budget(250));
      if (landing)
        expect.soft(landMs, `${name}: landed`).toBeLessThan(budget(250));
    }
    // At the size cap, the decision still never blocks. (Landing then is
    // ProseMirror's own plain-text paste of thousands of lines; for deep
    // lists and `<u>` / `</u>` runs it takes seconds, as a ⌘⇧V paste of
    // them does today: `fix/paste-rules-quadratic`.)
    const slowPlain = new Set(["deep lists", "unclosed <u>", "stray </u>"]);
    for (const [name, make] of LANDING.filter(([n]) => !slowPlain.has(n))) {
      // A document of its own: Yjs keeps every reset paste's structs, and
      // one document took the 8 KiB pastes and four of these past Hocus's
      // document cap (2 MiB then, 8 MiB since #511); refused, it turns read-only and the next paste never
      // lands (Firefox, slower than the refusal, met it every run).
      await open(page);
      const { blockMs, decideMs } = await fastestPaste(
        page,
        make(CAP).slice(0, CAP),
        (t) => t.blockMs < budget(50) && t.decideMs < budget(250),
      );
      expect
        .soft(blockMs, `${name} at the cap: the paste event`)
        .toBeLessThan(budget(50));
      expect
        .soft(decideMs, `${name} at the cap: decided`)
        .toBeLessThan(budget(250));
    }
  });

  test("inline HTML is parsed on the main thread only up to the cost cap", async ({
    page,
  }) => {
    // Inline HTML makes the worker hand the parse to the main thread, and
    // each tag costs a DOMParser and a ProseMirror parse (`<span>` is the
    // slowest measured): 15,600 tags in list items took 145 ms before
    // each was charged `MARKDOWN_PASTE_TAG_COST`.
    await open(page);
    const items = (n: number) =>
      `<u>x</u>\n\n${"- <span><span><span><span>\n".repeat(n)}`;
    // Just under both caps: the cost (the tags' `<` and `>` are delimiters
    // too, about 4% more) and the worker's exact count of HTML tokens.
    const fits = Math.min(
      Math.floor(
        (0.95 * MARKDOWN_PASTE_MAX_COST) / MARKDOWN_PASTE_TAG_COST / 4,
      ),
      Math.floor(MARKDOWN_PASTE_MAX_HTML_TOKENS / 4),
    );
    const { replayMs } = await paste(page, items(fits));
    expect(replayMs, `${fits * 4} tags`).toBeGreaterThan(0);
    // The replay is the parse plus inserting the items (30–74 ms for 339
    // items on an Apple M5 Max), under the landing budgets above.
    expect(replayMs, `${fits * 4} tags`).toBeLessThan(budget(150));
    expect(await bodyTypes(page)).toContain("bulletList");
    // Over it, plain text: no main-thread parse.
    await reset(page);
    await paste(page, items(4 * fits));
    expect(await bodyTypes(page)).not.toContain("bulletList");
    // Comments are HTML tokens too: 9,900 `<!-->` (charged) and 1,200
    // (under the cost cap, over the worker's exact count) both land plain.
    for (const lines of [3_300, 400]) {
      await reset(page);
      await paste(page, `<u>x</u>\n\n${"- x<!--><!--><!-->\n".repeat(lines)}`);
      expect(await bodyTypes(page), `${lines * 3} comments`).not.toContain(
        "bulletList",
      );
    }
  });

  test("ordinary Markdown converts, as one undo step", async ({ page }) => {
    await open(page);
    const readme = (
      "## Section\n\nSome *emphasis* and **strong** text with `code` and " +
      "[a link](https://example.com).\n\n- one\n- **two**\n- three\n\n"
    ).repeat(60);
    const { landMs } = await paste(page, readme);
    expect(landMs).toBeLessThan(budget(250));
    expect(await marksIn(page)).toEqual(
      expect.arrayContaining(["bold", "hyperlink", "inlineCode", "italic"]),
    );
    expect(await bodyTypes(page)).toContain("bulletList");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => bodyTypes(page)).toEqual(["paragraph"]);
  });

  test("⌘⇧V pastes plain text at once", async ({ page }) => {
    await open(page);
    const { landMs } = await paste(
      page,
      "## Not a heading\n\n- nor a list",
      true,
    );
    expect(landMs).toBeLessThan(budget(50));
    expect(await bodyTypes(page)).not.toContain("bulletList");
  });
});
