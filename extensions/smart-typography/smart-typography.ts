import type { InputRule } from "@tiptap/core";
import {
  closeDoubleQuote,
  openDoubleQuote,
  Typography,
} from "@tiptap/extension-typography";
import type { Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";

import { readEarlier } from "@/extensions/block-direction/read-earlier";
import { firstLetter } from "@/lib/i18n/dir";

const ARABIC_LETTER = /\p{sc=Arab}/u;

const OPEN_GUILLEMET = openDoubleQuote("«");

/** The `"` rules for Arabic-script text, keyed by the rule they replace. */
const GUILLEMETS = new Map(
  [OPEN_GUILLEMET, closeDoubleQuote("»")].map((rule) => [
    String(rule.find),
    rule,
  ]),
);

const letterOf = (block: Node) => firstLetter(block.textContent);

/**
 * Whether a `"` typed at `pos` becomes a guillemet. A closing mark matches
 * the block's open one, so «Next.js» pairs up. Otherwise the block's first
 * letter decides, or, while it has none, the nearest earlier block's (an
 * empty line after a Persian one, as the caret rule in `render-once`).
 */
function typesGuillemet(
  state: EditorState,
  pos: number,
  closing: boolean,
): boolean {
  const $pos = state.doc.resolve(pos);
  const open =
    closing &&
    /[«“][^«»“”]*$/.exec($pos.parent.textBetween(0, $pos.parentOffset))?.[0];
  if (open) return open[0] === "«";
  const letter = letterOf($pos.parent) ?? readEarlier($pos, letterOf);
  return ARABIC_LETTER.test(letter ?? "");
}

type RuleHandler = InputRule["handler"];

/**
 * The handler for one typed match: the rule's guillemet when the `"` is
 * typed in Arabic-script text (`typesGuillemet`), the rule's own otherwise.
 */
function pickHandler(
  props: Parameters<RuleHandler>[0],
  handler: RuleHandler,
  guillemet: InputRule | undefined,
): RuleHandler {
  return guillemet &&
    typesGuillemet(props.state, props.range.from, guillemet !== OPEN_GUILLEMET)
    ? guillemet.handler
    : handler;
}

/**
 * Smart quotes and dashes, gated by the `smartQuotes` preference (owner
 * Q2, preferences design §5.10). Each rule reads the `<html>` attribute
 * the boot script sets when it is off, so the extensions never rebuild;
 * a `null` handler makes Tiptap insert the typed text as is. Code blocks
 * and inline code never get input rules.
 *
 * Quote marks follow the block's script (languages design §6.5): `"`
 * becomes « » in Arabic-script text (Arabic, Persian, Urdu) and “ ”
 * everywhere else, Hebrew included, and a closing `"` matches the open
 * mark before it; `'` is the same in every script.
 * Tiptap's own RTL quotes read only the editor-wide `textDirection`,
 * which TinyDocy leaves unset (P2.13).
 */
export const SmartTypography = Typography.extend({
  addInputRules() {
    const rules = this.parent?.() ?? [];
    for (const rule of rules) {
      const handler = rule.handler;
      const guillemet = GUILLEMETS.get(String(rule.find));
      rule.handler = (props) =>
        document.documentElement.dataset.smartQuotes === "off"
          ? null
          : pickHandler(props, handler, guillemet)(props);
    }
    return rules;
  },
});
