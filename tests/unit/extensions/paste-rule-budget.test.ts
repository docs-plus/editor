import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";

import {
  countPasteRuleMatches,
  PASTE_RULE_MAX_MATCHES,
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

/**
 * Tiptap's paste rules convert each match with steps on one transaction,
 * so a paste costs matches² (main: 12 KB of `` `a` `` took 10 s here).
 * `PasteRuleBudget` caps the matches one paste converts. These budgets are
 * a few times what the fix measures and a small fraction of main's time.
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

  it("converts exactly the budget, in one block or across lines", () => {
    const line = open();
    pasteText("`a` ".repeat(PASTE_RULE_MAX_MATCHES), line);
    expect(marksIn(line).inlineCode).toBe(PASTE_RULE_MAX_MATCHES);
    line.destroy();

    const lines = open();
    pasteText("*a*\n".repeat(PASTE_RULE_MAX_MATCHES), lines);
    expect(marksIn(lines).italic).toBe(PASTE_RULE_MAX_MATCHES);
  });

  it("converts applyPasteRules inserts within the budget", () => {
    const target = open();
    target.commands.insertContent("x `one` y `two`", { applyPasteRules: true });
    expect(marksIn(target).inlineCode).toBe(2);
  });
});

describe("PasteRuleBudget: over the budget", () => {
  it("keeps a rule's syntax as typed past the budget", () => {
    const target = open();
    const text = "`a` ".repeat(PASTE_RULE_MAX_MATCHES + 1);
    pasteText(text, target);
    expect(marksIn(target)).toEqual({});
    expect(textOf(target)).toContain(text);
  });

  it("shares one budget between the rules of a paste", () => {
    const target = open();
    const half = PASTE_RULE_MAX_MATCHES / 2 + 10;
    pasteText(`${"`c` ".repeat(half)}${"https://a.b/ ".repeat(half)}`, target);
    // One rule fits; the other's matches no longer do and stay as typed.
    expect(Object.values(marksIn(target))).toEqual([half]);
  });

  it("budgets applyPasteRules inserts", () => {
    const target = open();
    target.commands.insertContent("`a` ".repeat(PASTE_RULE_MAX_MATCHES + 1), {
      applyPasteRules: true,
    });
    expect(marksIn(target)).toEqual({});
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
      expect(pasteText(text)).toBeLessThan(150);
    });
  }

  // Mostly delimiters with no line breaks: one long block, the worst case.
  const inline = PASTE_FUZZ_TOKENS.filter((token) => !token.includes("\n"));
  for (const seed of PASTE_FUZZ_SEEDS) {
    it(`pastes 32 KB of seeded delimiter text (seed ${seed}) within budget`, () => {
      pasteText("warm `up`");
      expect(pasteText(seededPasteText(seed, 32 * KB, inline))).toBeLessThan(
        150,
      );
    });
  }

  it("pastes 8 KB of one-match lines within budget", () => {
    // 2,048 paragraphs; the paste itself (no rules) is most of the time.
    pasteText("warm `up`");
    expect(pasteText("`a`\n".repeat(2 * KB))).toBeLessThan(250);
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

describe("countPasteRuleMatches", () => {
  it("counts textblock matches outside code and stops past the limit", () => {
    const target = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "`h`" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "`a` `b`" }] },
          { type: "codeBlock", content: [{ type: "text", text: "`c` `d`" }] },
        ],
      },
    });
    editor = target;
    const { doc } = target.state;
    const all = { from: 0, to: doc.content.size };
    const find = /`([^`]+)`/g;
    expect(countPasteRuleMatches(doc, all, find, 100)).toBe(3);
    expect(countPasteRuleMatches(doc, all, find, 1)).toBe(2);
    const finder = (text: string) =>
      text.includes("`a`") ? [{ index: 0, text: "`a`" }] : [];
    expect(countPasteRuleMatches(doc, all, finder, 100)).toBe(1);
  });
});
