import {
  type EnableRules,
  type ExtendedRegExpMatchArray,
  Extension,
  getExtensionField,
  getSchemaTypeByName,
  isExtensionRulesEnabled,
  isRegExp,
  PasteRule,
  type PasteRuleMatch,
  pasteRulesPlugin,
  sortExtensions,
} from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";

/**
 * Tiptap's paste rules apply a rule's matches as steps on one transaction,
 * and each match maps through every step before it and rebuilds its
 * block, so a rule's work grows with the square of its matches: 16 KB of
 * `` `a` `` in one block took 10 s and 63 KB crashed the tab. Two caps
 * bound it. Past either, a rule converts its first matches and leaves the
 * rest as typed.
 *
 * The matches one textblock converts, across every rule: the cost is worst
 * where the matches share a block.
 */
export const PASTE_RULE_MAX_MATCHES_PER_BLOCK = 100;

/** The matches one paste converts, across every rule and block. */
export const PASTE_RULE_MAX_MATCHES = 500;

/** Where a regex rule's own match rides through `PasteRuleMatch.data`. */
const REGEX_MATCH = "pasteRuleBudgetMatch";

/** Whether `tr` makes Tiptap's paste rules run. */
function runsPasteRules(tr: Transaction): boolean {
  const ui = tr.getMeta("uiEvent");
  return ui === "paste" || ui === "drop" || !!tr.getMeta("applyPasteRules");
}

/**
 * Owns every extension's paste rules (bold, italic, strike, inline code,
 * highlight, links, media embeds) and caps the matches they convert.
 *
 * Tiptap builds one paste-rule plugin per extension with no hook to wrap
 * the rules, so before the plugins are built this turns `enablePasteRules`
 * off and builds the same rules itself: those the editor would have
 * enabled, in Tiptap's order and `this` context. A host that sets
 * `enablePasteRules` again (`setOptions`, before or after the view mounts)
 * gets Tiptap's own, unbudgeted rule plugins beside these whenever the
 * plugins are rebuilt.
 *
 * The caps apply in each rule's `find`, so a match past them never reaches
 * Tiptap's handler loop, where even a skipped match maps through every
 * step. The budget is counted on exactly the text Tiptap scans, whatever
 * range a paste, drop or `applyPasteRules` insert gives it. (Tiptap sizes
 * an `applyPasteRules` range by the inserted string, which overshoots once
 * matches lose their delimiters, and throws on main for three or more; the
 * app makes no such inserts.)
 *
 * The rules run from this extension's place in the plugin list rather than
 * each mark's: after Hyperlink's autolink, before TitleDocument's title and
 * trailing-node fixes (pinned in the unit tests).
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

    // The paste being applied: what it may still convert, in all and per
    // textblock. Reset by the plugin below, which runs before the rules in
    // the same `applyTransaction`. Every rule scans the same textblocks in
    // the same order (Tiptap calls `find` once per textblock outside code),
    // so a block is its index in the current rule's scan. A media rule that
    // turns a line into an embed shifts later rules' indices by one; the
    // paste cap still holds.
    let left = PASTE_RULE_MAX_MATCHES;
    let perBlock: number[] = [];
    let scanning: PasteRule | null = null;
    let block = 0;

    /** Opens the next textblock of `rule`'s scan; returns what it may take. */
    const take = (rule: PasteRule): number => {
      block = rule === scanning ? block + 1 : 0;
      scanning = rule;
      return Math.min(
        PASTE_RULE_MAX_MATCHES_PER_BLOCK - (perBlock[block] ?? 0),
        left,
      );
    };
    const spend = (count: number) => {
      left -= count;
      perBlock[block] = (perBlock[block] ?? 0) + count;
    };

    const budget = (rule: PasteRule): PasteRule => {
      const { find } = rule;
      if (!isRegExp(find)) {
        return new PasteRule({
          find: (text, event) => {
            const limit = take(rule);
            const found =
              limit > 0 ? (find(text, event) ?? []).slice(0, limit) : [];
            spend(found.length);
            return found;
          },
          handler: rule.handler,
        });
      }
      // As a function, so it can stop early; Tiptap would hand a function's
      // match to the handler without its groups, so the regex match rides
      // in `data` and goes back in before the rule's handler sees it.
      return new PasteRule({
        find: (text) => {
          const found: PasteRuleMatch[] = [];
          const limit = take(rule);
          if (limit > 0) {
            for (const match of text.matchAll(find)) {
              found.push({
                index: match.index,
                text: match[0],
                data: { [REGEX_MATCH]: match },
              });
              if (found.length === limit) break;
            }
          }
          spend(found.length);
          return found;
        },
        handler: (props) =>
          rule.handler({
            ...props,
            match: props.match.data?.[REGEX_MATCH] as ExtendedRegExpMatchArray,
          }),
      });
    };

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

    const resetBudget = new Plugin({
      appendTransaction([tr]) {
        if (runsPasteRules(tr)) {
          left = PASTE_RULE_MAX_MATCHES;
          perBlock = [];
          scanning = null;
        }
        return null;
      },
    });

    return rules.length
      ? [resetBudget, ...pasteRulesPlugin({ editor, rules: rules.map(budget) })]
      : [];
  },
});
