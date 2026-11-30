/** OB2: the keyboard shortcut sheet's rows and the app keymap (§2.2). */
import { describe, expect, test } from "bun:test";

import { isShortcutSheetKey } from "@/components/shortcut-sheet/open-shortcut-sheet";
import {
  buildShortcutSections,
  filterSections,
  SHEET_GROUPS,
  spokenCombo,
} from "@/components/shortcut-sheet/shortcut-rows";
import { APP_KEYMAP, type AppKey, toAccelerator } from "@/lib/app-keymap";
import { TAB_BAR_SHORTCUTS } from "@/lib/app-shortcuts";
import { editorActions } from "@/lib/editor-actions";
import { formatKeyCombo } from "@/lib/editor-actions/key-combo";

const actions = editorActions.list();
const CASES = [
  { target: "desktop", mac: true },
  { target: "desktop", mac: false },
  { target: "web", mac: true },
  { target: "web", mac: false },
] as const;

/** A combo as the key it means on this OS (Mod is ⌘ or Ctrl). */
const canonical = (combo: string, mac: boolean) =>
  formatKeyCombo(combo, mac).toLowerCase();

describe("buildShortcutSections", () => {
  test.each(CASES)(
    "$target, mac $mac: every registry shortcut is listed, groups in order",
    ({ target, mac }) => {
      const sections = buildShortcutSections({ actions, target, mac });
      const rows = sections.flatMap((section) => section.rows);
      for (const action of actions.filter((a) => a.shortcut))
        expect(rows.some((row) => row.key === action.id)).toBe(true);
      const order = sections.map((section) =>
        SHEET_GROUPS.indexOf(section.group),
      );
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(sections.at(-1)?.group).toBe("Markdown you can type");
      expect(rows.some((row) => row.key === "app:shortcuts.open")).toBe(true);
    },
  );

  test.each(CASES)(
    "$target, mac $mac: no combo on two rows",
    ({ target, mac }) => {
      const seen = new Map<string, string>();
      // Unit tests run the web build's registry; the desktop build moves
      // Subscript to ⌘⇧, so ⌘, can open Settings (`SUBSCRIPT_SHORTCUT`).
      const built =
        target === "desktop"
          ? actions.map((action) =>
              action.id === "mark.subscript"
                ? { ...action, shortcut: "Mod-Shift-," }
                : action,
            )
          : actions;
      for (const section of buildShortcutSections({
        actions: built,
        target,
        mac,
      })) {
        for (const row of section.rows) {
          if (!row.combo) continue;
          const key = canonical(row.combo, mac);
          expect(seen.get(key) ?? row.key).toBe(row.key);
          seen.set(key, row.key);
        }
      }
    },
  );

  test("web lists the tab bar's keys, desktop the window's", () => {
    const keys = (target: "web" | "desktop", standalone = false) =>
      buildShortcutSections({ actions, target, mac: true, standalone })
        .flatMap((s) => s.rows)
        .map((r) => r.key);
    // ⌘T and ⌘W belong to the browser, except in the installed app.
    expect(keys("web")).toEqual(
      expect.arrayContaining(["tab:previousTab", "tab:nextTab"]),
    );
    expect(keys("web")).not.toContain("tab:closeTab");
    expect(keys("web", true)).toContain("tab:closeTab");
    expect(keys("web")).not.toContain("app:doc.new");
    expect(keys("desktop")).toContain("app:doc.new");
    expect(keys("desktop")).not.toContain("tab:nextTab");
  });

  test("the tab rows are TAB_BAR_SHORTCUTS, so they can't drift", () => {
    const rows = buildShortcutSections({
      actions,
      target: "web",
      mac: true,
      standalone: true,
    })
      .flatMap((s) => s.rows)
      .filter((r) => r.key.startsWith("tab:"));
    for (const [command, combo] of Object.entries(TAB_BAR_SHORTCUTS))
      expect(rows.find((r) => r.key === `tab:${command}`)?.combo).toBe(combo);
  });

  test("Markdown rows come from the registry's hints", () => {
    const markdown = buildShortcutSections({
      actions,
      target: "web",
      mac: true,
    })
      .find((s) => s.group === "Markdown you can type")
      ?.rows.map((r) => r.markdown);
    for (const hint of ["## ", "- ", "[ ] ", "> ", "```", "**text**"])
      expect(markdown).toContain(hint);
  });

  test("the filter folds case and accents, and matches keys", () => {
    const sections = buildShortcutSections({
      actions,
      target: "web",
      mac: true,
    });
    const shown = (row: { combo?: string; markdown?: string }) =>
      row.combo ? formatKeyCombo(row.combo, true) : (row.markdown ?? "");
    const bold = filterSections(sections, "BÓLD", shown);
    expect(bold.flatMap((s) => s.rows).map((r) => r.key)).toContain(
      "mark.bold",
    );
    expect(filterSections(sections, "zzz", shown)).toEqual([]);
    expect(filterSections(sections, "  ", shown)).toEqual(sections);
  });
});

describe("keys in words and ⌘/", () => {
  test("spokenCombo", () => {
    expect(spokenCombo("Mod-Shift-7", true)).toBe("Command Shift 7");
    expect(spokenCombo("Mod-Shift-7", false)).toBe("Control Shift 7");
    expect(spokenCombo("Mod-/", true)).toBe("Command Slash");
    expect(spokenCombo("Mod--", false)).toBe("Control Minus");
    expect(spokenCombo("Alt-Meta-n", true)).toBe("Option Command N");
  });

  test("⌘/ is the physical Slash key with the primary modifier only", () => {
    const key = (over: Partial<KeyboardEvent>) => ({
      code: "Slash",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...over,
    });
    expect(isShortcutSheetKey(key({ metaKey: true }), true)).toBe(true);
    expect(isShortcutSheetKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isShortcutSheetKey(key({ ctrlKey: true }), true)).toBe(false);
    // ⌘? stays the macOS Help search.
    expect(
      isShortcutSheetKey(key({ metaKey: true, shiftKey: true }), true),
    ).toBe(false);
    expect(
      isShortcutSheetKey(key({ metaKey: true, code: "Digit7" }), true),
    ).toBe(false);
  });
});

describe("APP_KEYMAP", () => {
  test("ids are unique and every key on macOS or elsewhere is set", () => {
    const ids = APP_KEYMAP.map((key) => key.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const key of APP_KEYMAP as readonly AppKey[])
      expect(key.mac ?? key.other).toBeTruthy();
  });

  test("accelerators in Electron notation", () => {
    expect(toAccelerator("Mod-n")).toBe("CmdOrCtrl+N");
    expect(toAccelerator("Ctrl-Meta-s")).toBe("Ctrl+Cmd+S");
    expect(toAccelerator("Mod--")).toBe("CmdOrCtrl+-");
    expect(toAccelerator("Mod-=")).toBe("CmdOrCtrl+=");
    expect(toAccelerator("F11")).toBe("F11");
  });
});
