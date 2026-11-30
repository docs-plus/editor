/**
 * One-time hints (onboarding design §2.1, OB2): a pill, which is also the
 * screen-reader announcement (`announce()`), shown once per id, at the
 * moment a person's action suggests a wrong model ("pull" help). Never in
 * the editor chunk: the handlers that fire hints import this lazily or
 * live outside it.
 *
 * - Seen ids live in the `tinydocy-ui` slot `hints` (allowlisted, so it
 *   survives Forget my choices; session-only under
 *   `NEXT_PUBLIC_REMEMBER_CHOICES=0`, like every other slot).
 * - Read in the handler that fires the hint, never at render.
 * - At most one hint per window per 10 minutes; never while a dialog,
 *   menu, popover or the palette is open; never during a hold (the first
 *   60 s after the welcome sheet closes, {@link holdHints}).
 * - No "show tips again": every hint's text is also in Help and the
 *   shortcut sheet.
 */
import { announce, type NoticeAction } from "@/lib/announce";
import {
  type ChoiceSpec,
  readChoice,
  rememberChoice,
} from "@/lib/remembered-choice";

/** The v1 catalogue (§2.1). `md-paste` keeps its own P2.12 slot. */
export const HINT_IDS = ["save-key", "close-tab", "template-vars"] as const;
export type HintId = (typeof HINT_IDS)[number];

const isHintId = (value: unknown): value is HintId =>
  (HINT_IDS as readonly unknown[]).includes(value);

/**
 * Stored ids: any short list of strings, so an id a newer build added (or
 * one this build dropped) never makes every seen hint show again; reads
 * keep only the ids this build knows ({@link seenHints}).
 */
export const HINTS_CHOICE: ChoiceSpec<readonly string[]> = {
  slot: "hints",
  maxRecent: 0,
  validate: (value: unknown): value is readonly string[] =>
    Array.isArray(value) &&
    value.length <= 32 &&
    value.every((id) => typeof id === "string" && id.length <= 32),
  fallback: [],
};

/** The hints already shown, as ids this build knows. */
export function seenHints(): HintId[] {
  return readChoice(HINTS_CHOICE).last.filter(isHintId);
}

/** At most one hint per window this often (§2.1). */
export const HINT_INTERVAL_MS = 10 * 60_000;
/** No hint this long after the welcome sheet closes (§2.1). */
export const WELCOME_HOLD_MS = 60_000;

/** Open surfaces a hint must not talk over. */
const BUSY =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [data-command-palette]';

/** Shown in this page, also when choices are not remembered. */
const shownHere = new Set<HintId>();
let lastShownAt = Number.NEGATIVE_INFINITY;
let heldUntil = Number.NEGATIVE_INFINITY;

const now = () => performance.now();

/** Keeps hints quiet for `ms` from now (the welcome sheet just closed). */
export function holdHints(ms = WELCOME_HOLD_MS): void {
  heldUntil = Math.max(heldUntil, now() + ms);
}

function busy(): boolean {
  return (
    typeof document !== "undefined" && document.querySelector(BUSY) !== null
  );
}

/**
 * Shows hint `id` once, ever. Returns whether it showed. A hint that can't
 * show now (rate limit, an open surface, a hold) is not marked seen, so
 * its next trigger may show it.
 */
export function showHintOnce(
  id: HintId,
  message: string,
  action?: NoticeAction,
): boolean {
  if (shownHere.has(id)) return false;
  if (seenHints().includes(id)) return false;
  const at = now();
  if (at < heldUntil || at - lastShownAt < HINT_INTERVAL_MS || busy())
    return false;
  shownHere.add(id);
  lastShownAt = at;
  rememberChoice(HINTS_CHOICE, [
    ...seenHints().filter((seen) => seen !== id),
    id,
  ]);
  announce(message, action ? { action } : {});
  return true;
}

/** Tests: forget what this page showed and every limit. */
export function resetHintsForTests(): void {
  shownHere.clear();
  lastShownAt = Number.NEGATIVE_INFINITY;
  heldUntil = Number.NEGATIVE_INFINITY;
}

/** The copy of each hint (§2.1), so tests and callers share it. */
export const HINT_COPY = {
  "save-key": {
    desktop: "TinyDocy saves as you type.",
    library: "Your documents save in this browser as you type.",
  },
  "close-tab":
    "Closing a tab doesn't delete anything. Find your documents in the sidebar.",
  "template-vars":
    "Tip: type {{date}} in a template to fill in the date each time you use it.",
} as const;
