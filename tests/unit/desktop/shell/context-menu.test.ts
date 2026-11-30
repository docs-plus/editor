/**
 * P2.9a: the editor's native context menu (UX §2.3, §2.5 "Editor text").
 */
import { describe, expect, test } from "bun:test";

import type { MenuItemConstructorOptions } from "electron";

import {
  buildContextMenuTemplate,
  type ContextParams,
  MAX_SUGGESTIONS,
} from "@/desktop/main/context-menu-template";
import {
  chromeOptions,
  fitToWorkArea,
  titlebarHeight,
  trafficLightPosition,
} from "@/desktop/main/window-chrome";

const FLAGS = {
  canUndo: true,
  canRedo: true,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canDelete: true,
  canSelectAll: true,
  canEditRichly: true,
} as ContextParams["editFlags"];

function params(overrides: Partial<ContextParams> = {}): ContextParams {
  return {
    isEditable: true,
    misspelledWord: "",
    dictionarySuggestions: [],
    selectionText: "",
    linkURL: "",
    editFlags: FLAGS,
    ...overrides,
  };
}

function build(input: ContextParams, mac = true) {
  const log: string[] = [];
  const template = buildContextMenuTemplate(input, {
    mac,
    replaceMisspelling: (word) => log.push(`replace ${word}`),
    addToDictionary: (word) => log.push(`add ${word}`),
    openLink: (url) => log.push(`open ${url}`),
    copyLink: (url) => log.push(`copy ${url}`),
    lookUp: () => log.push("lookUp"),
  });
  return { template, log };
}

const labels = (items: MenuItemConstructorOptions[]) =>
  items.map((item) =>
    item.type === "separator" ? "—" : (item.label ?? item.role),
  );

function clickLabel(items: MenuItemConstructorOptions[], label: string) {
  const click = items.find((item) => item.label === label)?.click;
  expect(click).toBeDefined();
  (click as unknown as () => void)();
}

describe("editor context menu", () => {
  test("a misspelled word: up to five suggestions, then Add to Dictionary", () => {
    const { template, log } = build(
      params({
        misspelledWord: "teh",
        dictionarySuggestions: ["the", "tea", "ten", "tech", "tee", "teeth"],
      }),
    );
    expect(labels(template)).toEqual([
      "the",
      "tea",
      "ten",
      "tech",
      "tee",
      "Add to Dictionary",
      "—",
      "cut",
      "copy",
      "paste",
      "pasteAndMatchStyle",
      "selectAll",
    ]);
    expect(MAX_SUGGESTIONS).toBe(5);
    clickLabel(template, "tea");
    clickLabel(template, "Add to Dictionary");
    expect(log).toEqual(["replace tea", "add teh"]);
  });

  test("no guesses still offers Add to dictionary (sentence case off macOS)", () => {
    const { template } = build(params({ misspelledWord: "qzx" }), false);
    expect(labels(template).slice(0, 2)).toEqual([
      "No Guesses Found",
      "Add to dictionary",
    ]);
    expect(template[0].enabled).toBe(false);
  });

  test("clipboard items follow the edit flags", () => {
    const { template } = build(
      params({ editFlags: { ...FLAGS, canCut: false, canPaste: false } }),
    );
    const byRole = (role: string) =>
      template.find((item) => item.role === role)?.enabled;
    expect(byRole("cut")).toBe(false);
    expect(byRole("copy")).toBe(true);
    expect(byRole("paste")).toBe(false);
    expect(byRole("pasteAndMatchStyle")).toBe(false);
  });

  test("read-only text with a selection: Copy and Look Up", () => {
    const { template, log } = build(
      params({ isEditable: false, selectionText: "TinyDocy" }),
    );
    expect(labels(template)).toEqual(["copy", "—", "Look Up “TinyDocy”"]);
    clickLabel(template, "Look Up “TinyDocy”");
    expect(log).toEqual(["lookUp"]);
    expect(
      labels(
        build(params({ isEditable: false, selectionText: "x" }), false)
          .template,
      ),
    ).toEqual(["copy"]);
  });

  test("Look Up shortens a long selection and skips several lines", () => {
    const long = build(
      params({ isEditable: false, selectionText: "a".repeat(40) }),
    ).template;
    expect(long.at(-1)?.label).toBe(`Look Up “${"a".repeat(24)}…”`);
    const lines = build(
      params({ isEditable: false, selectionText: "one\ntwo" }),
    ).template;
    expect(labels(lines)).toEqual(["copy"]);
  });

  test("an https link: Open Link and Copy Link; other schemes get none", () => {
    const url = "https://example.com/a";
    const { template, log } = build(
      params({ isEditable: false, linkURL: url }),
    );
    expect(labels(template)).toEqual(["Open Link", "Copy Link"]);
    clickLabel(template, "Open Link");
    clickLabel(template, "Copy Link");
    expect(log).toEqual([`open ${url}`, `copy ${url}`]);
    for (const linkURL of ["javascript:alert(1)", "file:///etc/passwd", "x"])
      expect(build(params({ isEditable: false, linkURL })).template).toEqual(
        [],
      );
  });

  test("nothing to offer: no menu", () => {
    expect(build(params({ isEditable: false })).template).toEqual([]);
  });
});

describe("window chrome per OS (UX §2.1)", () => {
  test("macOS: hiddenInset, traffic lights centred in the 40 px row", () => {
    expect(chromeOptions("darwin", false)).toEqual({
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 13 },
    });
  });

  test("Windows: hidden title bar, caption buttons in the sidebar's tone", () => {
    expect(chromeOptions("win32", false)).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { height: 40, color: "#fafafa", symbolColor: "#0a0a0a" },
    });
    expect(chromeOptions("win32", true).titleBarOverlay).toEqual({
      height: 40,
      color: "#171717",
      symbolColor: "#fafafa",
    });
  });

  test("the chrome follows the interface zoom (#216 review)", () => {
    expect(titlebarHeight(1)).toBe(40);
    expect(titlebarHeight(0.75)).toBe(30);
    expect(titlebarHeight(2)).toBe(80);
    expect(trafficLightPosition(1)).toEqual({ x: 14, y: 13 });
    expect(trafficLightPosition(2)).toEqual({ x: 14, y: 33 });
    expect(trafficLightPosition(0.75)).toEqual({ x: 14, y: 8 });
    expect(chromeOptions("win32", false, 1.5).titleBarOverlay).toMatchObject({
      height: 60,
    });
    expect(chromeOptions("darwin", false, 2).trafficLightPosition).toEqual({
      x: 14,
      y: 33,
    });
  });

  test("Settings fits the display's work area at a high zoom (#216 review)", () => {
    const area = { width: 1280, height: 800 };
    expect(fitToWorkArea(1360, 520, area)).toEqual({
      width: 1280,
      height: 520,
    });
    expect(fitToWorkArea(680, 900, area)).toEqual({ width: 680, height: 800 });
    expect(fitToWorkArea(680, 520, area)).toEqual({ width: 680, height: 520 });
  });

  test("Linux: the native frame with a visible menu bar", () => {
    expect(chromeOptions("linux", false)).toEqual({ autoHideMenuBar: false });
  });
});
