/**
 * The registry render boundary (languages design §3.3). Action labels,
 * keywords and `Enabled` reasons stay English data in `lib/editor-actions`;
 * renderers translate them at the edge through these lookups, so the
 * per-label cost is zero and English needs no catalog.
 *
 * Keys (written by `scripts/i18n/extract.ts` into `locales/en/actions.json`
 * and, from L2a, `reasons.json`):
 * - `action.<id>.label`
 * - `action.<id>.keywords`: comma-separated search words (an ASCII comma,
 *   or the Arabic `،` and CJK `、` `，` a translator naturally types)
 * - `action.<id>.option.<value>`: a fixed option's label ("Small text",
 *   "Flowchart"); options built at run time (saved formats) stay as given
 * - `reason:<English text>`
 *
 * Render sites (L2a): the row button, menu items, the palette, tooltips,
 * the bubble and the "/" menu.
 */
import { lookup } from "@/lib/i18n/t-core";

/** Keyword separators: ASCII, Arabic-script and CJK commas. */
const KEYWORD_SEPARATOR = /[,،、，]/;

interface LabelledAction {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[];
}

/** The translated label, else the registry's English. */
export const actionLabel = (action: LabelledAction): string =>
  lookup(`action.${action.id}.label`) ?? action.label;

/** The translated search words, else the registry's English ones. */
export function actionKeywords(action: LabelledAction): readonly string[] {
  const translated = lookup(`action.${action.id}.keywords`);
  if (translated === undefined) return action.keywords ?? [];
  return translated
    .split(KEYWORD_SEPARATOR)
    .map((word) => word.trim())
    .filter(Boolean);
}

/** The translated label of one of an action's options. */
export const optionLabel = (
  action: { readonly id: string },
  option: { readonly value: unknown; readonly label: string },
): string =>
  lookup(`action.${action.id}.option.${String(option.value)}`) ?? option.label;

/** A disabled reason, looked up by its English text. */
export const reasonText = (english: string): string =>
  lookup(`reason:${english}`) ?? english;

/**
 * dnd-kit's drag instructions, only when a catalog translates them
 * (`core.dnd.help`); otherwise undefined, so dnd-kit's own English is used
 * and the app ships no second copy. One key for every sortable list.
 */
export function dndInstructions(): { draggable: string } | undefined {
  const draggable = lookup("core.dnd.help");
  return draggable === undefined ? undefined : { draggable };
}

/**
 * Sortable items' role description (`core.dnd.sortable`), as `useSortable`
 * attributes, only when translated: an undefined value would override
 * dnd-kit's own "sortable".
 */
export function dndSortableAttributes():
  | { roleDescription: string }
  | undefined {
  const roleDescription = lookup("core.dnd.sortable");
  return roleDescription === undefined ? undefined : { roleDescription };
}
