import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";

import { buildPaletteSections } from "@/components/smart-toolbar/palette/palette-sections";
import { editorActions } from "@/lib/editor-actions";
import type { AnyAction } from "@/lib/editor-actions/types";
import { computeContext } from "@/lib/editor-context/snapshot";
import { createTestEditor } from "@/tests/helpers/create-test-editor";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

/*
 * The palette's preferences (preferences design §4.5): every page and view
 * preference is a lazy `prefs.` action that writes through the prefs
 * store, never the document.
 */

type Module = typeof import("@/lib/editor-actions/prefs-actions");
type Store = typeof import("@/lib/prefs/store-web");
type Announce = typeof import("@/lib/announce");

const html = document.documentElement;
let editor: Editor | undefined;

async function load() {
  const { loadPrefsActions } = await importFresh<Module>(
    "@/lib/editor-actions/prefs-actions",
  );
  const prefsActions = await loadPrefsActions();
  const store: Store = await import("@/lib/prefs/store-web");
  const announce: Announce = await import("@/lib/announce");
  editor = createTestEditor();
  const byId = (id: string): AnyAction => {
    const action = prefsActions.find((a) => a.id === id);
    if (!action) throw new Error(`no ${id}`);
    return action;
  };
  const run = (id: string, arg?: unknown) =>
    byId(id).run(editor as Editor, arg);
  return { prefsActions, store, announce, byId, run };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("tinydocy-look", "new");
});

afterEach(() => {
  delete window.__TINYDOCY_WEB_SETTINGS;
  editor?.destroy();
  editor = undefined;
  localStorage.clear();
  for (const name of [...html.attributes].map(({ name }) => name)) {
    if (name.startsWith("data-") || name === "spellcheck") {
      html.removeAttribute(name);
    }
  }
  html.removeAttribute("style");
  html.classList.remove("dark");
  resetModules();
});

describe("prefs actions", () => {
  it("are view actions that never change the document, outside the registry", async () => {
    const { prefsActions } = await load();
    expect(prefsActions.length).toBeGreaterThan(10);
    for (const action of prefsActions) {
      expect(action.id).toStartWith("prefs.");
      expect(action.group).toBe("view");
      expect(action.contexts).toBe("any");
      expect(action.mutates).toBe(false);
      expect(editorActions.has(action.id)).toBe(false);
    }
    expect(new Set(prefsActions.map((a) => a.id)).size).toBe(
      prefsActions.length,
    );
  });

  it("reach every page and view preference of §2.1 the web has", async () => {
    const { prefsActions } = await load();
    expect(prefsActions.map((a) => a.id)).toEqual([
      "prefs.pagePopover",
      "prefs.appearance",
      "prefs.textLarger",
      "prefs.textSmaller",
      "prefs.textSizeReset",
      "prefs.pageStyle",
      "prefs.pageWidth",
      "prefs.defaultPageWidth",
      "prefs.font",
      "prefs.spacing",
      "prefs.letters",
      "prefs.readingMode",
      "prefs.spellcheck",
      "prefs.smartQuotes",
      "prefs.rememberPlace",
      "prefs.contrast",
      "prefs.motion",
      "prefs.settings",
    ]);
  });

  it("a style sets every knob, and the knobs write overrides", async () => {
    const { store, run } = await load();
    expect(run("prefs.pageStyle", "comfortable")).toBe(true);
    expect(store.getPrefs().page).toEqual({ style: "comfortable" });
    expect(run("prefs.font", "mono")).toBe(true);
    expect(run("prefs.spacing", "compact")).toBe(true);
    expect(run("prefs.letters", "wider")).toBe(true);
    expect(run("prefs.pageWidth", "full")).toBe(true);
    expect(store.getPrefs().page).toEqual({
      style: "comfortable",
      font: "mono",
      spacing: "compact",
      letters: "wider",
      width: "full",
    });
  });

  it("refuse an argument outside their choices", async () => {
    const { store, run } = await load();
    const before = store.getPrefs().page;
    for (const id of [
      "prefs.pageStyle",
      "prefs.pageWidth",
      "prefs.defaultPageWidth",
      "prefs.font",
      "prefs.spacing",
      "prefs.letters",
      "prefs.appearance",
    ]) {
      expect(run(id, "bogus")).toBe(false);
      expect(run(id, undefined)).toBe(false);
    }
    expect(store.getPrefs().page).toEqual(before);
  });

  it("step the text size with the pill, and stop at the limits", async () => {
    const { store, announce, byId, run } = await load();
    const ctx = () => computeContext(editor as Editor);
    expect(byId("prefs.textSizeReset").enabled(ctx())).not.toBe(true);
    run("prefs.textLarger");
    expect(store.getPrefs().page).toEqual({ style: "default", size: 18 });
    expect(announce.getNotice()?.text).toBe("Text size 18 px");
    expect(byId("prefs.textSizeReset").enabled(ctx())).toBe(true);
    run("prefs.textSizeReset");
    expect(store.getPrefs().page).toEqual({ style: "default" });
    for (let i = 0; i < 10; i++) run("prefs.textSmaller");
    expect(byId("prefs.textSmaller").enabled(ctx())).toEqual({
      reason: "Smallest text size.",
    });
    expect(byId("prefs.textLarger").enabled(ctx())).toBe(true);
  });

  it("in classic, Larger text keeps the leaving-classic pill and its Undo", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { store, announce, run } = await load();
    expect(store.getPrefs().page).toEqual({ style: "classic" });
    run("prefs.textLarger");
    expect(store.getPrefs().page).toEqual({ style: "default" });
    const notice = announce.getNotice();
    expect(notice?.text).toBe("Pages now use the new look.");
    expect(notice?.action?.label).toBe("Undo");
    notice?.action?.run();
    expect(store.getPrefs().page).toEqual({ style: "classic" });
  });

  it("toggle the switches and say so", async () => {
    const { store, announce, run, byId } = await load();
    const ctx = computeContext(editor as Editor);
    expect(byId("prefs.spellcheck").isActive?.(ctx)).toBe(true);
    run("prefs.spellcheck");
    expect(store.getPrefs().spellcheck).toBe(false);
    expect(html.getAttribute("spellcheck")).toBe("false");
    expect(announce.getNotice()?.text).toBe("Spelling check off");
    run("prefs.smartQuotes");
    expect(store.getPrefs().smartQuotes).toBe(false);
    run("prefs.contrast");
    expect(store.getPrefs().a11y.contrast).toBe("more");
    run("prefs.motion");
    expect(store.getPrefs().a11y.motion).toBe("reduce");
    run("prefs.readingMode");
    expect(html.hasAttribute("data-reading")).toBe(true);
    run("prefs.readingMode");
    expect(html.hasAttribute("data-reading")).toBe(false);
  });

  it("set the appearance through the theme store", async () => {
    const { run } = await load();
    run("prefs.appearance", "dark");
    expect(localStorage.getItem("tinydocy-theme")).toBe("dark");
    expect(html.classList.contains("dark")).toBe(true);
    run("prefs.appearance", "light");
    expect(html.classList.contains("dark")).toBe(false);
  });

  it("offer no web Settings while W13 is dark", async () => {
    const { byId } = await load();
    const ctx = computeContext(editor as Editor);
    expect(byId("prefs.settings").offered?.(ctx)).toBe(false);
    expect(byId("prefs.settings").run(editor as Editor, "general")).toBe(false);
  });

  it("offer the web Settings dialog's panes with it on (W13)", async () => {
    window.__TINYDOCY_WEB_SETTINGS = true;
    const { byId } = await load();
    const ctx = computeContext(editor as Editor);
    const settings = byId("prefs.settings");
    expect(settings.offered?.(ctx)).toBe(true);
    expect(settings.options?.(ctx).map((option) => option.label)).toEqual([
      "Settings: General",
      "Settings: Page",
      "Settings: Writing",
      "Settings: Privacy",
    ]);
    // Desktop-only panes are refused.
    expect(settings.run(editor as Editor, "about")).toBe(false);
  });

  it("run in a read-only document: they change no text", async () => {
    const { store, prefsActions } = await load();
    (editor as Editor).setEditable(false);
    const sections = buildPaletteSections({
      ctx: computeContext(editor as Editor),
      actions: prefsActions,
      recentKeys: [],
    });
    const items = sections.flatMap((section) => section.items);
    const style = items.find((item) => item.key === "prefs.pageStyle:compact");
    expect(style?.disabledReason).toBeUndefined();
    expect(store.getPrefs().page).toEqual({ style: "default" });
  });

  it("list in the palette's View group, the choice in effect marked current", async () => {
    const { prefsActions, run } = await load();
    run("prefs.pageWidth", "wide");
    const sections = buildPaletteSections({
      ctx: computeContext(editor as Editor),
      actions: [...editorActions.list(), ...prefsActions],
      recentKeys: [],
    });
    const view = sections.find((section) => section.heading === "View");
    const labels = view?.items.map((item) => item.label) ?? [];
    expect(labels).toContain("Page width: Wide");
    expect(labels).toContain("Page style: High legibility");
    expect(labels).toContain("Check spelling while typing");
    const current = view?.items
      .filter((item) => item.current)
      .map((item) => item.label);
    expect(current).toEqual(
      expect.arrayContaining([
        "Page style: Default",
        "Page width: Wide",
        "Font: Default (Arial)",
        "Spacing: Normal",
        "Letter spacing: Normal",
        "Check spelling while typing",
      ]),
    );
    expect(current).not.toContain("Page width: Standard");
  });
});
