/**
 * The recently used templates (onboarding design §3.5 step 7, TM1): the
 * `tinydocy-ui` slot `recentTemplates`, at most 5 keys, newest first: a
 * template's id, or `starter:<id>`. Local only, like every slot.
 */
import {
  type ChoiceSpec,
  readChoice,
  rememberChoice,
} from "@/lib/remembered-choice";

export const MAX_RECENT_TEMPLATES = 5;

const KEY = /^(starter:[a-z-]{1,32}|[0-9a-f-]{36})$/;

export const RECENT_TEMPLATES_CHOICE: ChoiceSpec<readonly string[]> = {
  slot: "recentTemplates",
  maxRecent: 0,
  validate: (value: unknown): value is readonly string[] =>
    Array.isArray(value) &&
    value.length <= MAX_RECENT_TEMPLATES &&
    value.every((key) => typeof key === "string" && KEY.test(key)),
  fallback: [],
};

export const starterKey = (id: string) => `starter:${id}`;

export function readRecentTemplates(): readonly string[] {
  return readChoice(RECENT_TEMPLATES_CHOICE).last;
}

export function rememberTemplateUse(key: string): void {
  if (!KEY.test(key)) return;
  const next = [key, ...readRecentTemplates().filter((k) => k !== key)].slice(
    0,
    MAX_RECENT_TEMPLATES,
  );
  rememberChoice(RECENT_TEMPLATES_CHOICE, next);
}

/**
 * The picker's selected row: the one the person moved to while it is
 * shown, else the most recently used template that is shown (newest
 * first, never list order), else the first row.
 */
export function pickSelected<Row extends { key: string }>(
  visible: readonly Row[],
  recent: readonly string[],
  active: string | null,
): Row | null {
  return (
    visible.find((row) => row.key === active) ??
    recent
      .map((key) => visible.find((row) => row.key === key))
      .find((row): row is Row => row !== undefined) ??
    visible[0] ??
    null
  );
}
