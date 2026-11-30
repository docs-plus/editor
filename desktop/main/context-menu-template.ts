/**
 * The editor context menu as data (UX §2.5 "Editor text"; P2.9a). Types
 * only from Electron, so a unit test covers it; `context-menu.ts` shows it.
 */
import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";

/** The `context-menu` parameters this menu reads. */
export type ContextParams = Pick<
  ContextMenuParams,
  | "isEditable"
  | "misspelledWord"
  | "dictionarySuggestions"
  | "selectionText"
  | "linkURL"
  | "editFlags"
>;

export type ContextDeps = {
  mac: boolean;
  replaceMisspelling: (word: string) => void;
  addToDictionary: (word: string) => void;
  openLink: (url: string) => void;
  copyLink: (url: string) => void;
  lookUp: () => void;
};

export const MAX_SUGGESTIONS = 5;
/** Look Up's label quotes at most this many characters of the selection. */
const LOOK_UP_CHARS = 24;

const separator: MenuItemConstructorOptions = { type: "separator" };

function isHttpsLink(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Groups with a separator between non-empty ones. */
function joinGroups(
  groups: MenuItemConstructorOptions[][],
): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    if (out.length > 0) out.push(separator);
    out.push(...group);
  }
  return out;
}

export function buildContextMenuTemplate(
  params: ContextParams,
  deps: ContextDeps,
): MenuItemConstructorOptions[] {
  const { mac } = deps;
  const flags = params.editFlags;
  const word = params.misspelledWord;
  const selection = params.selectionText.trim();

  const spelling: MenuItemConstructorOptions[] = [];
  if (params.isEditable && word) {
    const suggestions = params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS);
    for (const suggestion of suggestions)
      spelling.push({
        label: suggestion,
        click: () => deps.replaceMisspelling(suggestion),
      });
    if (suggestions.length === 0)
      spelling.push({ label: "No Guesses Found", enabled: false });
    spelling.push({
      label: mac ? "Add to Dictionary" : "Add to dictionary",
      click: () => deps.addToDictionary(word),
    });
  }

  const edit: MenuItemConstructorOptions[] = params.isEditable
    ? [
        { role: "cut", enabled: flags.canCut },
        { role: "copy", enabled: flags.canCopy },
        { role: "paste", enabled: flags.canPaste },
        { role: "pasteAndMatchStyle", enabled: flags.canPaste },
        { role: "selectAll", enabled: flags.canSelectAll },
      ]
    : selection
      ? [{ role: "copy", enabled: flags.canCopy }]
      : [];

  const link: MenuItemConstructorOptions[] = isHttpsLink(params.linkURL)
    ? [
        {
          label: mac ? "Open Link" : "Open link",
          click: () => deps.openLink(params.linkURL),
        },
        {
          label: mac ? "Copy Link" : "Copy link",
          click: () => deps.copyLink(params.linkURL),
        },
      ]
    : [];

  const lookUp: MenuItemConstructorOptions[] =
    mac && selection && !selection.includes("\n")
      ? [
          {
            label: `Look Up “${
              selection.length > LOOK_UP_CHARS
                ? `${selection.slice(0, LOOK_UP_CHARS)}…`
                : selection
            }”`,
            click: () => deps.lookUp(),
          },
        ]
      : [];

  return joinGroups([spelling, edit, link, lookUp]);
}
