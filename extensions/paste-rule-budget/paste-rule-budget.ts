import {
  type EnableRules,
  Extension,
  getExtensionField,
  getSchemaTypeByName,
  isExtensionRulesEnabled,
  isRegExp,
  PasteRule,
  type PasteRuleFinder,
  pasteRulesPlugin,
  sortExtensions,
} from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";

/**
 * The most matches one paste converts, across every paste rule. Tiptap
 * applies a rule's matches as steps on one transaction, each step mapping
 * through the ones before it and rebuilding the block, so the work grows
 * with the square of the matches: 16 KB of `` `a` `` took 10 s and 63 KB
 * crashed the tab. 100 matches take about 15 ms. A rule whose matches do
 * not fit in what is left keeps its syntax as typed (all of it: a rule
 * converts every match or none), like a Markdown paste over its cost limit.
 */
export const PASTE_RULE_MAX_MATCHES = 100;

/** The range one paste changed, as Tiptap's paste rules scan it. */
interface PasteRange {
  from: number;
  to: number;
}

/** The paste being applied and the matches it may still convert. */
interface PasteBudget extends PasteRange {
  left: number;
}

/**
 * Counts the matches `find` has in `from`–`to`, as Tiptap's paste rules see
 * the text (each textblock outside code, leaf nodes as U+FFFC), stopping
 * once the count passes `limit`.
 */
export function countPasteRuleMatches(
  doc: PMNode,
  { from, to }: PasteRange,
  find: PasteRuleFinder,
  limit: number,
): number {
  let count = 0;
  doc.nodesBetween(from, Math.min(to, doc.content.size), (node, pos) => {
    if (count > limit) return false;
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    const start = Math.max(from, pos) - pos;
    const end = Math.min(to, pos + node.content.size) - pos;
    if (start >= end) return false;
    const text = node.textBetween(start, end, undefined, "\ufffc");
    if (isRegExp(find)) {
      for (const _ of text.matchAll(find)) if (++count > limit) break;
    } else {
      count += find(text, null)?.length ?? 0;
    }
    return false;
  });
  return count;
}

/** The range a paste, drop or `applyPasteRules` insert changed, if any. */
function pastedRange(
  tr: Transaction,
  before: PMNode,
  after: PMNode,
): PasteRange | null {
  const ui = tr.getMeta("uiEvent");
  if (ui !== "paste" && ui !== "drop" && !tr.getMeta("applyPasteRules")) {
    return null;
  }
  const from = before.content.findDiffStart(after.content);
  const to = before.content.findDiffEnd(after.content);
  if (from == null || !to || from === to.b) return null;
  // The same bounds Tiptap's paste rules scan.
  return { from: Math.max(from - 1, 0), to: to.b - 1 };
}

/**
 * Owns every extension's paste rules (bold, italic, strike, inline code,
 * highlight, links, media embeds) and gives each paste a match budget.
 * Tiptap builds one paste-rule plugin per extension with no hook to wrap
 * them, so before the plugins are built this turns `enablePasteRules` off
 * and builds the same rules itself: those the editor would have enabled, in
 * Tiptap's order and `this` context, behind a plugin that records the range
 * each paste changed. A rule's first match in a paste counts the rule's
 * matches in that range; when they do not fit in the paste's budget
 * (`PASTE_RULE_MAX_MATCHES`) it returns null, which drops the rule's
 * transaction before it holds any steps.
 */
export const PasteRuleBudget = Extension.create<
  Record<string, never>,
  { enabled: EnableRules }
>({
  name: "pasteRuleBudget",

  addStorage() {
    return { enabled: true };
  },

  onBeforeCreate() {
    this.storage.enabled = this.editor.options.enablePasteRules;
    this.editor.options.enablePasteRules = false;
  },

  addProseMirrorPlugins() {
    const { editor } = this;
    const { enabled } = this.storage;

    // Set and read inside one `applyTransaction`, the paste's.
    let paste: PasteBudget | null = null;
    const verdicts = new WeakMap<Transaction, boolean>();

    const budget = (rule: PasteRule) =>
      new PasteRule({
        find: rule.find,
        handler: (props) => {
          const { tr } = props.state;
          let allowed = verdicts.get(tr);
          if (allowed === undefined) {
            const count = paste
              ? countPasteRuleMatches(tr.doc, paste, rule.find, paste.left)
              : 0;
            allowed = !paste || count <= paste.left;
            if (paste && allowed) paste.left -= count;
            verdicts.set(tr, allowed);
          }
          return allowed ? rule.handler(props) : null;
        },
      });

    const rules = sortExtensions(
      [...editor.extensionManager.extensions].reverse(),
    ).flatMap((extension) => {
      if (!isExtensionRulesEnabled(extension, enabled)) return [];
      const addPasteRules = getExtensionField<() => PasteRule[]>(
        extension,
        "addPasteRules",
        {
          name: extension.name,
          options: extension.options,
          storage: editor.extensionStorage[extension.name as never],
          editor,
          type: getSchemaTypeByName(extension.name, editor.schema),
        },
      );
      return addPasteRules?.() ?? [];
    });

    const recordRange = new Plugin({
      appendTransaction(transactions, oldState, newState) {
        const range = pastedRange(transactions[0], oldState.doc, newState.doc);
        paste = range && { ...range, left: PASTE_RULE_MAX_MATCHES };
        return null;
      },
    });

    return rules.length
      ? [recordRange, ...pasteRulesPlugin({ editor, rules: rules.map(budget) })]
      : [];
  },
});
