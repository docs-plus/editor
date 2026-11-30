import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";

import {
  PASTE_RULE_MAX_MATCHES,
  PASTE_RULE_MAX_MATCHES_PER_BLOCK,
} from "@/extensions/paste-rule-budget";
import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";
import {
  PASTE_FUZZ_SEEDS,
  PASTE_FUZZ_TOKENS,
  seededPasteText,
} from "@/tests/helpers/paste-fuzz";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

/**
 * Tiptap's paste rules convert each match with steps on one transaction,
 * so a paste costs matches² (main: 12 KB of `` `a` `` took 10 s here).
 * `PasteRuleBudget` caps the matches a rule converts in one block and in
 * one paste. These budgets are a few times what the fix measures and a
 * small fraction of main's time.
 */
const KB = 1024;

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function open(extensions = DEFAULT_EXTENSIONS): Editor {
  editor = createTestEditor({ extensions });
  editor.commands.focus("end");
  return editor;
}

/** Pastes `text` as plain text (⌘⇧V) and returns how long it took. */
function pasteText(text: string, into = open()): number {
  const start = performance.now();
  into.view.pasteText(text);
  return performance.now() - start;
}

function marksIn(target: Editor): Record<string, number> {
  const counts: Record<string, number> = {};
  target.state.doc.descendants((node) => {
    for (const mark of node.marks) {
      counts[mark.type.name] = (counts[mark.type.name] ?? 0) + 1;
    }
  });
  return counts;
}

function textOf(target: Editor): string {
  return target.state.doc.textContent;
}

/** `text` repeated up to `size` characters. */
const fill = (text: string, size: number) =>
  text.repeat(Math.ceil(size / text.length)).slice(0, size);

describe("PasteRuleBudget: ordinary pastes still convert", () => {
  it("converts bold, italic, strike, code, highlight and links", () => {
    const target = open();
    pasteText(
      "a **bold** b *italic* c ~~gone~~ d `code` e ==mark== f https://example.com",
      target,
    );
    expect(marksIn(target)).toEqual({
      bold: 1,
      italic: 1,
      strike: 1,
      inlineCode: 1,
      highlight: 1,
      hyperlink: 1,
    });
    expect(textOf(target)).toContain(
      "a bold b italic c gone d code e mark f https://example.com",
    );
  });

  it("converts a whole block's budget", () => {
    const target = open();
    pasteText("`a` ".repeat(PASTE_RULE_MAX_MATCHES_PER_BLOCK), target);
    expect(marksIn(target).inlineCode).toBe(PASTE_RULE_MAX_MATCHES_PER_BLOCK);
  });

  it("converts every line of an ordinary multi-line paste", () => {
    const links = open();
    pasteText("see https://example.com/page\n".repeat(500), links);
    expect(marksIn(links).hyperlink).toBe(500);
    links.destroy();

    const code = open();
    pasteText("run `cmd` now\n".repeat(500), code);
    expect(marksIn(code).inlineCode).toBe(500);
  });

  it("converts rules that follow one that changed the block", () => {
    const target = open();
    pasteText(`${"`c` ".repeat(50)}${"**b** x ".repeat(50)}tail`, target);
    expect(marksIn(target)).toEqual({ inlineCode: 50, bold: 50 });
    expect(textOf(target)).toMatch(/^[^`*]*c b x[^`*]*b x tail$/);
  });

  // Two matches: on main, an insert with three or more throws inside
  // Tiptap's own scan (its range is the inserted string's length).
  it("converts applyPasteRules inserts", () => {
    const target = open();
    target.commands.insertContent("x `one` y `two`", { applyPasteRules: true });
    expect(marksIn(target).inlineCode).toBe(2);
  });
});

describe("PasteRuleBudget: over the budget", () => {
  it("converts a block's first matches and keeps the rest as typed", () => {
    const target = open();
    const extra = "`z` `z`";
    pasteText(
      `${"`a` ".repeat(PASTE_RULE_MAX_MATCHES_PER_BLOCK)}${extra}`,
      target,
    );
    expect(marksIn(target).inlineCode).toBe(PASTE_RULE_MAX_MATCHES_PER_BLOCK);
    expect(textOf(target)).toContain(` ${extra}`);
  });

  it("converts a paste's first matches across lines and rules", () => {
    const target = open();
    const half = PASTE_RULE_MAX_MATCHES / 2 + 10;
    pasteText(
      `${"`c`\n".repeat(half)}${"https://a.b/\n".repeat(half)}`,
      target,
    );
    const marks = marksIn(target);
    expect((marks.inlineCode ?? 0) + (marks.hyperlink ?? 0)).toBe(
      PASTE_RULE_MAX_MATCHES,
    );
  });
});

describe("PasteRuleBudget: pathological pastes stay linear", () => {
  // Main: ~10 s at 12 KB for the worst of these, quadratic in size.
  const shapes: Record<string, string> = {
    "italic after bold": `**b** ${fill("*a ", 64 * KB)}`,
    "inline code": fill("`a` ", 64 * KB),
    italic: fill("*a* ", 64 * KB),
    underscore: fill("_a_ ", 64 * KB),
    links: fill("https://a.b/ ", 64 * KB),
    "every rule": fill("**b** *i* `c` ~~s~~ ==h== https://x.y/ ", 64 * KB),
  };

  for (const [name, text] of Object.entries(shapes)) {
    it(`pastes 64 KB of ${name} in one block within budget`, () => {
      pasteText("warm `up`");
      expect(fastestOf(() => pasteText(text), budget(150))).toBeLessThan(
        budget(150),
      );
    });
  }

  // Mostly delimiters with no line breaks: one long block, the worst case.
  const inline = PASTE_FUZZ_TOKENS.filter((token) => !token.includes("\n"));
  for (const seed of PASTE_FUZZ_SEEDS) {
    it(`pastes 32 KB of seeded delimiter text (seed ${seed}) within budget`, () => {
      pasteText("warm `up`");
      const text = seededPasteText(seed, 32 * KB, inline);
      expect(fastestOf(() => pasteText(text), budget(150))).toBeLessThan(
        budget(150),
      );
    });
  }

  it("pastes 8 KB of one-match lines within budget", () => {
    // 2,048 paragraphs, the paste's cap of them converted.
    pasteText("warm `up`");
    const text = "`a`\n".repeat(2 * KB);
    expect(fastestOf(() => pasteText(text), budget(250))).toBeLessThan(
      budget(250),
    );
  });

  it("pastes 64 KB of every rule on every line within budget", () => {
    pasteText("warm `up`");
    const line = "**b** *i* `c` ~~s~~ ==h== https://x.y/\n";
    const text = fill(line, 64 * KB);
    expect(fastestOf(() => pasteText(text), budget(250))).toBeLessThan(
      budget(250),
    );
  });
});

describe("PasteRuleBudget: editor options", () => {
  function openWith(enablePasteRules: false | string[]): Editor {
    editor = new Editor({ extensions: DEFAULT_EXTENSIONS, enablePasteRules });
    editor.commands.focus("end");
    return editor;
  }

  it("keeps enablePasteRules: false", () => {
    const target = openWith(false);
    pasteText("**bold** `code`", target);
    expect(marksIn(target)).toEqual({});
  });

  it("keeps an enablePasteRules allowlist", () => {
    const target = openWith(["bold"]);
    pasteText("**bold** `code`", target);
    expect(marksIn(target)).toEqual({ bold: 1 });
  });
});

describe("PasteRuleBudget: plugin order", () => {
  // The rules run from this extension's place in the plugin list, not from
  // each mark's: after Hyperlink's autolink and before TitleDocument's
  // title and trailing-node fixes. Pinned so a reorder shows up here.
  it("links a pasted URL once", () => {
    const target = open();
    pasteText("see https://example.com/a now", target);
    const hrefs: string[] = [];
    target.state.doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === "hyperlink") hrefs.push(mark.attrs.href);
      }
    });
    expect(hrefs).toEqual(["https://example.com/a"]);
  });

  it("keeps the title and trailing paragraph on a whole-document paste", () => {
    const target = open();
    target.commands.selectAll();
    pasteText("*Title* x\nbody `c`", target);
    const { doc } = target.state;
    // As on main: the title stays an empty H1 and the lines follow it.
    expect(doc.firstChild?.type.name).toBe("heading");
    expect(doc.firstChild?.attrs.level).toBe(1);
    expect(doc.child(1).textContent).toBe("Title x");
    expect(marksIn(target)).toEqual({ italic: 1, inlineCode: 1 });
    expect(doc.lastChild?.type.name).toBe("paragraph");
  });
});
