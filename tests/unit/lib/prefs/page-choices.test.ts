import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type Choices = typeof import("@/lib/prefs/page-choices");
type Announce = typeof import("@/lib/announce");
type Store = typeof import("@/lib/prefs/store-web");
type Runtime = typeof import("@/lib/prefs/runtime");

const html = document.documentElement;
const ui = () => JSON.parse(localStorage.getItem("tinydocy-ui") ?? "null");

/** Fresh modules that share one store, announcer and runtime. */
async function load() {
  const choices = await importFresh<Choices>("@/lib/prefs/page-choices");
  const announce: Announce = await import("@/lib/announce");
  const store: Store = await import("@/lib/prefs/store-web");
  const runtime: Runtime = await import("@/lib/prefs/runtime");
  return { choices, announce, store, runtime };
}

let stop: (() => void) | undefined;

beforeEach(() => localStorage.clear());

afterEach(() => {
  stop?.();
  stop = undefined;
  localStorage.clear();
  for (const name of [...html.attributes].map(({ name }) => name)) {
    if (name.startsWith("data-") || name === "spellcheck") {
      html.removeAttribute(name);
    }
  }
  html.removeAttribute("style");
  resetModules();
});

describe("page choices", () => {
  it("leaving classic says so on the pill, and Undo is the way back", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { choices, announce, store, runtime } = await load();
    stop = runtime.startPrefsRuntime();
    choices.choosePageKnob("width", "wide");
    expect(store.getPrefs().page).toEqual({ style: "default", width: "wide" });
    // The runtime applied it at once.
    expect(html.getAttribute("data-page-style")).toBe("default");
    expect(html.getAttribute("data-page-width")).toBe("wide");
    const notice = announce.getNotice();
    expect(notice?.text).toBe(choices.LEAVING_CLASSIC);
    expect(notice?.action?.label).toBe("Undo");
    notice?.action?.run();
    expect(store.getPrefs().page).toEqual({ style: "classic" });
    expect(ui().slots.page).toBeUndefined();
    expect(html.getAttribute("data-page-style")).toBe("classic");
    expect(html.hasAttribute("data-page-width")).toBe(false);
  });

  it("a later change says nothing: only leaving classic is news", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const { choices, announce, store } = await load();
    choices.choosePageKnob("spacing", "relaxed");
    expect(store.getPrefs().page).toEqual({
      style: "default",
      spacing: "relaxed",
    });
    expect(announce.getNotice()).toBeNull();
  });

  it("starts the runtime when a control is used before it loaded", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const { choices, runtime } = await load();
    choices.choosePageKnob("size", 20);
    expect(html.getAttribute("data-text-size")).toBe("20");
    expect(html.style.getPropertyValue("--page-size")).toBe("1.25rem");
    // Idempotent: PageFrame's own start later is the same runtime.
    stop = runtime.startPrefsRuntime();
    expect(runtime.startPrefsRuntime()).toBe(stop);
  });

  it("A− and A+ step the ladder; classic steps from 15 px", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { choices, store } = await load();
    choices.stepPageTextSize(1);
    // 16 px is Default's own size, so no override is stored.
    expect(store.getPrefs().page).toEqual({ style: "default" });
    choices.stepPageTextSize(1);
    expect(store.getPrefs().page).toEqual({ style: "default", size: 18 });
    choices.stepPageTextSize(-1);
    choices.stepPageTextSize(-1);
    expect(store.getPrefs().page).toEqual({ style: "default", size: 14 });
    // At the end of the ladder a step stays there.
    choices.stepPageTextSize(-1);
    expect(store.getPrefs().page).toEqual({ style: "default", size: 14 });
  });

  it("choosing a style drops every override (Reset to Default)", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const { choices, store } = await load();
    choices.choosePageKnob("size", 24);
    choices.choosePageKnob("width", "narrow");
    choices.choosePage({ style: "default" });
    expect(store.getPrefs().page).toEqual({ style: "default" });
  });

  it("no width is selected in classic", async () => {
    const { choices } = await load();
    expect(choices.pageWidthOf({ style: "classic" })).toBeNull();
    expect(choices.pageWidthOf({ style: "default" })).toBe("standard");
    expect(choices.pageWidthOf({ style: "default", width: "full" })).toBe(
      "full",
    );
  });

  it("a size step says its size, or the limit; out of classic it keeps that pill", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const { choices, announce, store } = await load();
    choices.stepTextSizeWithPill(1);
    expect(announce.getNotice()?.text).toBe("Text size 18 px");
    choices.resetTextSizeWithPill();
    expect(store.getPrefs().page).toEqual({ style: "default" });
    expect(announce.getNotice()?.text).toBe("Text size 16 px");
    for (let i = 0; i < 8; i++) choices.stepTextSizeWithPill(-1);
    expect(announce.getNotice()?.text).toBe("Smallest text size");
  });

  it("stepping out of classic leaves the leaving-classic pill with Undo", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { choices, announce } = await load();
    choices.stepTextSizeWithPill(-1);
    const notice = announce.getNotice();
    expect(notice?.text).toBe(choices.LEAVING_CLASSIC);
    expect(notice?.action?.label).toBe("Undo");
  });
});
