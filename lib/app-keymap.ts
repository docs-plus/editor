/**
 * The app's own keys (onboarding design §2.2, UX §4.6): the keys that
 * belong to the window, not the editor. One table, read by the desktop
 * menus for their accelerators (`desktop/main/menu-template.ts`) and by the
 * keyboard shortcut sheet for its rows, so the two can't drift. Editor keys
 * stay in the action registry (`lib/editor-actions`).
 *
 * Dependency-free (types only), so main, the app shell and the lazy sheet
 * can all import it.
 */
import type { KeyCombo } from "@/lib/editor-actions/types";

/** The shortcut sheet's groups for app keys. */
export type AppKeyGroup = "Documents and tabs" | "Find" | "View";

/** Which build has the key. */
export type AppKeyTarget = "desktop" | "web";

export interface AppKey {
  readonly id: string;
  readonly label: string;
  readonly group: AppKeyGroup;
  /** The key on macOS; `null` when there is none there. */
  readonly mac: KeyCombo | null;
  /** The key on Windows and Linux; `null` when there is none there. */
  readonly other: KeyCombo | null;
  readonly targets: readonly AppKeyTarget[];
}

const both: readonly AppKeyTarget[] = ["desktop", "web"];
const desktop: readonly AppKeyTarget[] = ["desktop"];
const web: readonly AppKeyTarget[] = ["web"];

/**
 * ProseMirror notation (`Mod` is ⌘ on macOS, Ctrl elsewhere; `Meta` is ⌘
 * and `Ctrl` is ⌃ on macOS). Keys bound only on macOS are `null` off it:
 * Ctrl+Alt is AltGr on Windows and Linux (UX §4.6).
 */
export const APP_KEYMAP = [
  {
    id: "doc.new",
    label: "New document",
    group: "Documents and tabs",
    mac: "Mod-n",
    other: "Mod-n",
    targets: desktop,
  },
  {
    id: "window.new",
    label: "New window",
    group: "Documents and tabs",
    mac: "Alt-Meta-n",
    other: null,
    targets: desktop,
  },
  {
    id: "quickOpen",
    label: "Quick Open",
    group: "Documents and tabs",
    mac: "Mod-o",
    other: "Mod-o",
    targets: desktop,
  },
  {
    id: "import",
    label: "Import",
    group: "Documents and tabs",
    mac: "Alt-Meta-o",
    other: null,
    targets: desktop,
  },
  {
    id: "window.close",
    label: "Close window",
    group: "Documents and tabs",
    mac: "Mod-w",
    other: "Mod-w",
    targets: desktop,
  },
  {
    id: "tab.new",
    label: "New tab",
    group: "Documents and tabs",
    mac: "Mod-t",
    other: "Mod-t",
    targets: web,
  },
  {
    id: "tab.close",
    label: "Close tab",
    group: "Documents and tabs",
    mac: "Mod-w",
    other: "Mod-w",
    targets: web,
  },
  {
    id: "tab.previous",
    label: "Previous tab",
    group: "Documents and tabs",
    mac: "Mod-Shift-[",
    other: "Mod-Shift-[",
    targets: web,
  },
  {
    id: "tab.next",
    label: "Next tab",
    group: "Documents and tabs",
    mac: "Mod-Shift-]",
    other: "Mod-Shift-]",
    targets: web,
  },
  {
    id: "find.open",
    label: "Find",
    group: "Find",
    mac: "Mod-f",
    other: "Mod-f",
    targets: both,
  },
  {
    id: "find.next",
    label: "Find next",
    group: "Find",
    mac: "Mod-g",
    other: "F3",
    targets: both,
  },
  {
    id: "find.previous",
    label: "Find previous",
    group: "Find",
    mac: "Mod-Shift-g",
    other: "Shift-F3",
    targets: both,
  },
  {
    id: "find.replace",
    label: "Find and replace",
    group: "Find",
    mac: "Mod-Alt-f",
    other: "Mod-h",
    targets: desktop,
  },
  {
    id: "sidebar.toggle",
    label: "Show or hide the sidebar",
    group: "View",
    mac: "Ctrl-Meta-s",
    other: "Ctrl-Shift-d",
    targets: desktop,
  },
  {
    id: "text.larger",
    label: "Larger text",
    group: "View",
    mac: "Mod-=",
    other: "Mod-=",
    targets: desktop,
  },
  {
    id: "text.smaller",
    label: "Smaller text",
    group: "View",
    mac: "Mod--",
    other: "Mod--",
    targets: desktop,
  },
  {
    id: "text.reset",
    label: "Actual size",
    group: "View",
    mac: "Mod-0",
    other: "Mod-0",
    targets: desktop,
  },
  {
    id: "reading.toggle",
    label: "Reading mode",
    group: "View",
    mac: "Alt-Meta-r",
    other: null,
    targets: desktop,
  },
  {
    id: "fullscreen.toggle",
    label: "Full screen",
    group: "View",
    mac: "Ctrl-Meta-f",
    other: "F11",
    targets: desktop,
  },
  {
    id: "settings.open",
    label: "Settings",
    group: "View",
    mac: "Mod-,",
    other: "Mod-,",
    targets: desktop,
  },
  {
    id: "region.next",
    label: "Next area of the window",
    group: "View",
    mac: "F6",
    other: "F6",
    targets: desktop,
  },
  {
    id: "shortcuts.open",
    label: "Keyboard shortcuts",
    group: "View",
    mac: "Mod-/",
    other: "Mod-/",
    targets: both,
  },
] as const satisfies readonly AppKey[];

export type AppKeyId = (typeof APP_KEYMAP)[number]["id"];

/** The entry for `id`. */
export function appKey(id: AppKeyId): AppKey {
  return APP_KEYMAP.find((key) => key.id === id) as AppKey;
}

/** The key for `id` on this OS, or null. */
export function appKeyCombo(id: AppKeyId, mac: boolean): KeyCombo | null {
  const key = appKey(id);
  return mac ? key.mac : key.other;
}

const ACCELERATOR_PART: Readonly<Record<string, string>> = {
  Mod: "CmdOrCtrl",
  Meta: "Cmd",
  Ctrl: "Ctrl",
  Alt: "Alt",
  Shift: "Shift",
};

/**
 * An Electron accelerator for a combo: `"Mod-n"` → `"CmdOrCtrl+N"`,
 * `"Ctrl-Meta-s"` → `"Ctrl+Cmd+S"`, `"Mod--"` → `"CmdOrCtrl+-"`.
 */
export function toAccelerator(combo: KeyCombo): string {
  const parts = combo.split("-");
  let key = parts.pop() ?? "";
  if (key === "" && parts.at(-1) === "") {
    parts.pop();
    key = "-";
  }
  const mods = parts.map((part) => ACCELERATOR_PART[part] ?? part);
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join("+");
}

/** The menu accelerator for `id` on this OS, or none. */
export function menuAccelerator(
  id: AppKeyId,
  mac: boolean,
): { accelerator: string } | Record<string, never> {
  const combo = appKeyCombo(id, mac);
  return combo ? { accelerator: toAccelerator(combo) } : {};
}
