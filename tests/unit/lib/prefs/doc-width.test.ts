import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import type { PageWidth } from "@/lib/prefs/page-metrics";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

/*
 * A document's own page width (preferences design §2.1 row 8, §5.8):
 * library hosts install a store; Width then sets the shown document,
 * choosing the default's value removes the override, "Use for all
 * documents" moves it to the default, and the sandbox (no store) keeps the
 * app-wide width.
 */

type Choices = typeof import("@/lib/prefs/page-choices");
type DocWidth = typeof import("@/lib/prefs/doc-width");
type Store = typeof import("@/lib/prefs/store-web");
type Announce = typeof import("@/lib/announce");

const DOC = "doc-a";
const OTHER = "doc-b";

/** An in-memory `doc_view`, with a switch that makes writes fail. */
function memoryStore(seed: Record<string, PageWidth> = {}) {
  const rows = new Map<string, PageWidth>(Object.entries(seed));
  const state = { fail: false, reads: 0 };
  return {
    rows,
    state,
    store: {
      async read(docId: string) {
        state.reads++;
        return rows.get(docId) ?? null;
      },
      async write(docId: string, width: PageWidth | null) {
        if (state.fail) throw new Error("library_read_only");
        if (width === null) rows.delete(docId);
        else rows.set(docId, width);
      },
    },
  };
}

async function load() {
  const choices = await importFresh<Choices>("@/lib/prefs/page-choices");
  const docWidth: DocWidth = await import("@/lib/prefs/doc-width");
  const store: Store = await import("@/lib/prefs/store-web");
  const announce: Announce = await import("@/lib/announce");
  return { choices, docWidth, store, announce };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("tinydocy-look", "new");
});

afterEach(() => {
  localStorage.clear();
  for (const name of [...document.documentElement.attributes].map(
    ({ name }) => name,
  )) {
    if (name.startsWith("data-"))
      document.documentElement.removeAttribute(name);
  }
  document.documentElement.removeAttribute("style");
  resetModules();
});

describe("per-document width", () => {
  it("without a store (the sandbox), Width is the app-wide width", async () => {
    const { choices, docWidth, store } = await load();
    docWidth.showDocument(DOC);
    expect(docWidth.docWidthTarget()).toBeNull();
    choices.choosePageWidth("wide");
    expect(store.getPrefs().page).toEqual({ style: "default", width: "wide" });
    expect(await docWidth.loadDocWidth(DOC)).toBeNull();
  });

  it("reads once before mount, shared by every caller", async () => {
    const { docWidth } = await load();
    const memory = memoryStore({ [DOC]: "full" });
    docWidth.installDocWidthStore(memory.store);
    expect(docWidth.docWidthOf(DOC)).toBeUndefined();
    const [a, b] = await Promise.all([
      docWidth.loadDocWidth(DOC),
      docWidth.loadDocWidth(DOC),
    ]);
    expect([a, b]).toEqual(["full", "full"]);
    expect(memory.state.reads).toBe(1);
    expect(docWidth.docWidthOf(DOC)).toBe("full");
    expect(await docWidth.loadDocWidth(OTHER)).toBeNull();
  });

  it("an unreadable width reads as the default, so the page still shows", async () => {
    const { docWidth } = await load();
    docWidth.installDocWidthStore({
      read: () => Promise.reject(new Error("library_unavailable")),
      write: async () => undefined,
    });
    expect(await docWidth.loadDocWidth(DOC)).toBeNull();
    expect(docWidth.docWidthOf(DOC)).toBeNull();
  });

  it("Width sets the shown document; the default's value removes the row", async () => {
    const { choices, docWidth, store } = await load();
    const memory = memoryStore();
    docWidth.installDocWidthStore(memory.store);
    docWidth.showDocument(DOC);
    let changes = 0;
    docWidth.subscribeDocWidths(() => changes++);
    choices.choosePageWidth("wide");
    expect(docWidth.docWidthOf(DOC)).toBe("wide");
    expect(choices.shownPageWidth()).toBe("wide");
    expect(changes).toBe(1);
    await settle();
    expect(memory.rows.get(DOC)).toBe("wide");
    // The app default is untouched; another document keeps it.
    expect(store.getPrefs().page).toEqual({ style: "default" });
    expect(docWidth.docWidthOf(OTHER)).toBeUndefined();
    // Standard is the default's width: no row (§5.8).
    choices.choosePageWidth("standard");
    await settle();
    expect(memory.rows.has(DOC)).toBe(false);
    expect(docWidth.docWidthOf(DOC)).toBeNull();
  });

  it("Use for all documents moves the width to the default; Reset drops it", async () => {
    const { choices, docWidth, store } = await load();
    const memory = memoryStore({ [OTHER]: "narrow" });
    docWidth.installDocWidthStore(memory.store);
    docWidth.showDocument(DOC);
    choices.choosePageWidth("full");
    await settle();
    choices.useWidthForAll();
    await settle();
    expect(store.getPrefs().page).toEqual({ style: "default", width: "full" });
    expect(memory.rows.has(DOC)).toBe(false);
    // Other documents with their own width keep it.
    expect(memory.rows.get(OTHER)).toBe("narrow");

    choices.choosePageWidth("wide");
    await settle();
    expect(memory.rows.get(DOC)).toBe("wide");
    choices.resetDocWidth();
    await settle();
    expect(memory.rows.has(DOC)).toBe(false);
    expect(choices.shownPageWidth()).toBe("full");
  });

  it("a refused write puts the old width back and says so", async () => {
    const { choices, docWidth, announce } = await load();
    const memory = memoryStore();
    docWidth.installDocWidthStore(memory.store);
    docWidth.showDocument(DOC);
    await docWidth.loadDocWidth(DOC);
    memory.state.fail = true;
    choices.choosePageWidth("wide");
    expect(docWidth.docWidthOf(DOC)).toBe("wide");
    await settle();
    await settle();
    expect(docWidth.docWidthOf(DOC)).toBeNull();
    expect(announce.getNotice()?.text).toBe(choices.DOC_WIDTH_FAILED);
  });

  it("uninstalling the store forgets every width", async () => {
    const { docWidth } = await load();
    const memory = memoryStore({ [DOC]: "wide" });
    const uninstall = docWidth.installDocWidthStore(memory.store);
    docWidth.showDocument(DOC);
    await docWidth.loadDocWidth(DOC);
    uninstall();
    expect(docWidth.docWidthTarget()).toBeNull();
    expect(docWidth.docWidthOf(DOC)).toBeUndefined();
  });
});
