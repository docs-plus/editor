/**
 * The keyboard shortcut sheet's rows (onboarding design §2.2, OB2),
 * generated, never hand-written: editor rows from the action registry
 * (`shortcut`, `markdownHint`, label) and app rows from `APP_KEYMAP`, the
 * table the desktop menus read. Pure, so a test can check that every
 * registry shortcut is listed and that no combo appears twice.
 */
import {
  APP_KEYMAP,
  type AppKeyGroup,
  type AppKeyTarget,
} from "@/lib/app-keymap";
import { TAB_BAR_SHORTCUTS, type TabBarCommand } from "@/lib/app-shortcuts";
import type {
  ActionGroup,
  AnyAction,
  KeyCombo,
} from "@/lib/editor-actions/types";

export const SHEET_GROUPS = [
  "Text",
  "Paragraphs and headings",
  "Lists",
  "Insert",
  "Sections and outline",
  "Documents and tabs",
  "Find",
  "View",
  "Markdown you can type",
] as const;
export type SheetGroup = (typeof SHEET_GROUPS)[number];

/** Where each registry group's keys are listed. */
const GROUP_OF: Readonly<Record<ActionGroup, SheetGroup>> = {
  history: "Text",
  mark: "Text",
  color: "Text",
  size: "Text",
  format: "Text",
  memory: "Text",
  style: "Paragraphs and headings",
  align: "Paragraphs and headings",
  direction: "Paragraphs and headings",
  indent: "Paragraphs and headings",
  list: "Lists",
  insert: "Insert",
  table: "Insert",
  code: "Insert",
  media: "Insert",
  section: "Sections and outline",
  view: "View",
};

export interface SheetRow {
  /** Unique in the sheet. */
  key: string;
  label: string;
  /** A key combo (ProseMirror notation), or typed Markdown text. */
  combo?: KeyCombo;
  markdown?: string;
}

export interface SheetSection {
  group: SheetGroup;
  rows: SheetRow[];
}

const TAB_LABELS: Readonly<Record<TabBarCommand, string>> = {
  newTab: "New tab",
  closeTab: "Close tab",
  previousTab: "Previous tab",
  nextTab: "Next tab",
};

/**
 * Tab keys a browser keeps for itself: ⌘T and ⌘W open and close the
 * browser's tab, so the sheet lists them only in the installed app.
 */
const BROWSER_TAB_KEYS: ReadonlySet<TabBarCommand> = new Set([
  "newTab",
  "closeTab",
]);

export function buildShortcutSections(input: {
  actions: readonly AnyAction[];
  target: AppKeyTarget;
  mac: boolean;
  /** The web app runs installed (no browser tab around it). */
  standalone?: boolean;
}): SheetSection[] {
  const { actions, target, mac, standalone = false } = input;
  const byGroup = new Map<SheetGroup, SheetRow[]>(
    SHEET_GROUPS.map((group) => [group, []]),
  );
  const markdown: SheetRow[] = [];
  for (const action of actions) {
    if (action.shortcut)
      byGroup.get(GROUP_OF[action.group])?.push({
        key: action.id,
        label: action.label,
        combo: action.shortcut,
      });
    if (action.markdownHint)
      markdown.push({
        key: `md:${action.id}`,
        label: action.label,
        markdown: action.markdownHint,
      });
  }
  for (const key of APP_KEYMAP) {
    if (!(key.targets as readonly AppKeyTarget[]).includes(target)) continue;
    const combo = mac ? key.mac : key.other;
    if (!combo) continue;
    byGroup.get(key.group as AppKeyGroup)?.push({
      key: `app:${key.id}`,
      label: key.label,
      combo,
    });
  }
  // The sandbox's tab bar (web only), from its own key table.
  if (target === "web")
    for (const [command, combo] of Object.entries(TAB_BAR_SHORTCUTS) as [
      TabBarCommand,
      string,
    ][]) {
      if (!standalone && BROWSER_TAB_KEYS.has(command)) continue;
      byGroup.get("Documents and tabs")?.push({
        key: `tab:${command}`,
        label: TAB_LABELS[command],
        combo,
      });
    }
  byGroup.get("Markdown you can type")?.push(...markdown);
  return SHEET_GROUPS.map((group) => ({
    group,
    rows: byGroup.get(group) ?? [],
  })).filter((section) => section.rows.length > 0);
}

const SPOKEN_KEYS: Readonly<Record<string, string>> = {
  "/": "Slash",
  "\\": "Backslash",
  ",": "Comma",
  ".": "Period",
  "=": "Equals",
  "-": "Minus",
  "[": "Left bracket",
  "]": "Right bracket",
  "`": "Backtick",
};

/** The combo in words, for `aria-label` ("Command Shift 7", §5.3). */
export function spokenCombo(combo: KeyCombo, mac: boolean): string {
  const parts = combo.split("-");
  let key = parts.pop() ?? "";
  if (key === "" && parts.at(-1) === "") {
    parts.pop();
    key = "-";
  }
  const words: Record<string, string> = mac
    ? {
        Mod: "Command",
        Meta: "Command",
        Ctrl: "Control",
        Alt: "Option",
        Shift: "Shift",
      }
    : {
        Mod: "Control",
        Meta: "Meta",
        Ctrl: "Control",
        Alt: "Alt",
        Shift: "Shift",
      };
  const spokenKey =
    SPOKEN_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return [...parts.map((part) => words[part] ?? part), spokenKey].join(" ");
}

/** Lower case without accents, for the filter. */
export function foldForFilter(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** The sections whose rows match `query` (label, keys or Markdown). */
export function filterSections(
  sections: readonly SheetSection[],
  query: string,
  shown: (row: SheetRow) => string,
): SheetSection[] {
  const needle = foldForFilter(query.trim());
  if (!needle) return [...sections];
  return sections
    .map((section) => ({
      group: section.group,
      rows: section.rows.filter((row) =>
        foldForFilter(`${row.label} ${section.group} ${shown(row)}`).includes(
          needle,
        ),
      ),
    }))
    .filter((section) => section.rows.length > 0);
}
