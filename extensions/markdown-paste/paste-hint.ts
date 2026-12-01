import { announce } from "@/lib/announce";
import { formatKeyCombo } from "@/lib/editor-actions/key-combo";
import { t } from "@/lib/i18n/t-core";
import {
  type ChoiceSpec,
  readChoice,
  rememberChoice,
} from "@/lib/remembered-choice";
import { isMac } from "@/lib/shortcuts";

/**
 * Whether the one-time Markdown paste hint (details spec E2) was shown.
 * Under `tinydocy-ui`, so Forget my choices keeps it: it is not a choice.
 */
export const MARKDOWN_PASTE_HINT_CHOICE: ChoiceSpec<boolean> = {
  slot: "markdownPasteHint",
  maxRecent: 0,
  validate: (value: unknown): value is boolean => typeof value === "boolean",
  fallback: false,
};

/** Once per page, too, when choices are not remembered. */
let shown = false;

/** A touch screen has no ⌘⇧V to point to. */
const coarse = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

/** Safari, not a Chromium or Firefox build that names Safari too. */
const SAFARI = /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i;

/**
 * The key that pastes plain text here. Safari pastes nothing on ⌘⇧V: its
 * Paste and Match Style is ⌥⇧⌘V, which still holds Shift, so ProseMirror
 * takes the plain path (details spec E2).
 */
export function plainPasteCombo(userAgent: string): string {
  return SAFARI.test(userAgent) ? "Alt-Shift-Mod-v" : "Mod-Shift-v";
}

/**
 * "Pasted as formatted text. ⌘⇧V pastes plain text." (⌥⇧⌘V in Safari),
 * on the status pill and to screen readers, the first time Markdown
 * pastes as formatting.
 */
export function hintMarkdownPaste(): void {
  if (shown || readChoice(MARKDOWN_PASTE_HINT_CHOICE).last) return;
  shown = true;
  rememberChoice(MARKDOWN_PASTE_HINT_CHOICE, true);
  announce(
    coarse()
      ? t("core.paste.formatted", "Pasted as formatted text.")
      : t(
          "core.paste.formattedKey",
          "Pasted as formatted text. {shortcut} pastes plain text.",
          {
            shortcut: formatKeyCombo(
              plainPasteCombo(navigator.userAgent),
              isMac(),
            ),
          },
        ),
  );
}

/** For tests: forget that this page showed it. */
export function resetMarkdownPasteHint(): void {
  shown = false;
}
