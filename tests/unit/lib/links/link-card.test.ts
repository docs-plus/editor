import { afterEach, describe, expect, it, mock } from "bun:test";

import {
  cardPath,
  createLinkCard,
  currentTitleFor,
  editedLabel,
  type LinkCardHandlers,
  type LinkCardModel,
  sheetGroups,
} from "@/lib/links/link-card";
import type { LinkState } from "@/lib/links/resolve";

/**
 * The link card (search-linking §4.5a): content rules, the footer and ⋯
 * by state, and the ⋯ menu's keys (Esc peels one layer at a time; Tab
 * never traps).
 */
const resolves: LinkState = {
  state: "resolves",
  docId: "d",
  title: "Q4 budget",
  path: ["Work"],
  tocId: null,
};
const NOW = new Date(2026, 10, 30).getTime();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const node of mounted.splice(0)) node.remove();
});

function make(
  model: Partial<LinkCardModel> = {},
  mode: "hover" | "dialog" = "dialog",
  editable = true,
) {
  const handlers = {
    open: mock((_newTab: boolean) => {}),
    copy: mock(() => {}),
    restore: mock(() => {}),
    useCurrentTitle: mock((_title: string) => {}),
    removeLink: mock(() => {}),
    dismiss: mock(() => {}),
  } satisfies LinkCardHandlers;
  const card = createLinkCard(
    {
      state: resolves,
      linkText: "budget",
      details: { path: ["Work"], modifiedAt: NOW, snippet: "Numbers." },
      ...model,
    },
    handlers,
    { mode, editable, now: NOW },
  );
  document.body.append(card.element);
  mounted.push(card.element);
  const more = card.element.querySelector<HTMLButtonElement>(".is-more");
  const menu = card.element.querySelector<HTMLElement>("[role=menu]");
  const items = () => [
    ...card.element.querySelectorAll<HTMLElement>("[role=menuitem]"),
  ];
  return { card, handlers, more, menu, items };
}

const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );

describe("content rules", () => {
  it("shows one or two folders whole, deeper ones as first › … › last", () => {
    expect(cardPath([])).toBe("");
    expect(cardPath(["Work"])).toBe("Work");
    expect(cardPath(["Work", "Q4"])).toBe("Work › Q4");
    expect(cardPath(["Operations", "2025", "Reviews", "Q4 reviews"])).toBe(
      "Operations › … › Q4 reviews",
    );
  });

  it("dates without the year this year, with it otherwise", () => {
    const now = new Date(2026, 10, 30).getTime();
    expect(editedLabel(new Date(2026, 10, 12).getTime(), now)).toBe(
      "Edited 12 Nov",
    );
    expect(editedLabel(new Date(2025, 9, 2).getTime(), now)).toBe(
      "Edited 2 Oct 2025",
    );
  });

  it("offers Use Current Title only when the text differs, never loading", () => {
    const model: LinkCardModel = {
      state: resolves,
      linkText: "budget",
      details: { path: [] },
    };
    expect(currentTitleFor(model)).toBe("Q4 budget");
    expect(currentTitleFor({ ...model, linkText: " Q4 budget " })).toBeNull();
    expect(currentTitleFor({ ...model, details: null })).toBeNull();
    // A heading link compares with the heading, once known.
    const heading: LinkState = { ...resolves, tocId: "t" };
    expect(currentTitleFor({ ...model, state: heading })).toBeNull();
    expect(
      currentTitleFor({
        ...model,
        state: heading,
        details: { path: [], heading: "Travel" },
      }),
    ).toBe("Travel");
  });

  it("shares one isolate for title and heading, the glyph hidden", () => {
    const { card } = make({
      state: { ...resolves, tocId: "t" },
      details: { path: ["Work"], heading: "Travel" },
    });
    const run = card.element.querySelector("bdi.doc-link-card-run");
    expect(run?.getAttribute("dir")).toBe("auto");
    expect(run?.textContent).toBe("Q4 budget›, Travel");
    expect(
      card.element
        .querySelector(".doc-link-card-sep")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
  });

  it("puts In Trash in the meta line as a word", () => {
    const { card } = make({
      state: { state: "in_trash", docId: "d", title: "Old", tocId: null },
    });
    const meta = card.element.querySelector(".doc-link-card-meta");
    expect(meta?.textContent).toBe("In Trash·Work·Edited 30 Nov");
  });

  it("shows the snippet in its own direction", () => {
    const { card } = make();
    const snippet = card.element.querySelector(".doc-link-card-snippet");
    expect(snippet?.textContent).toBe("Numbers.");
    expect(snippet?.getAttribute("dir")).toBe("auto");
  });
});

describe("footer and ⋯ by state", () => {
  it("is Open, Copy Link and ⋯ on both shells", () => {
    for (const mode of ["hover", "dialog"] as const) {
      const { card } = make({}, mode);
      const names = [...card.element.querySelectorAll("button")].map(
        (b) => b.getAttribute("aria-label") ?? b.textContent,
      );
      expect(names).toEqual(["Open", "Copy Link", "More link actions"]);
    }
  });

  it("keeps the hover card's buttons out of the tab order, not the dialog's", () => {
    const hover = make({}, "hover").card.element;
    const dialog = make({}, "dialog").card.element;
    for (const button of hover.querySelectorAll("button")) {
      expect(button.tabIndex).toBe(-1);
    }
    for (const button of dialog.querySelectorAll("button")) {
      expect(button.tabIndex).toBe(0);
    }
    expect(hover.getAttribute("aria-hidden")).toBeNull();
  });

  it("goes to a section on here# links, with no Open in New Tab", () => {
    const { card, items } = make({
      state: { state: "here", tocId: "t" },
      details: { path: [], heading: "Budget assumptions" },
      linkText: "Budget assumptions",
    });
    expect(card.element.querySelector(".is-primary")?.textContent).toBe(
      "Go to Section",
    );
    expect(card.element.textContent).toContain("In this document");
    expect(items().map((item) => item.textContent)).toEqual(["Remove Link"]);
  });

  it("is labelled by its title, and busy while loading", () => {
    const { card } = make({ details: null });
    const id = card.element.getAttribute("aria-labelledby");
    expect(id && document.getElementById(id)?.textContent).toBe("budget");
    expect(card.element.getAttribute("aria-busy")).toBe("true");
    expect(card.element.textContent).toContain("Loading details");
    // Open is enabled while loading (deferred, never disabled).
    const open = card.element.querySelector<HTMLButtonElement>(".is-primary");
    expect(open?.disabled).toBe(false);
    expect(open?.getAttribute("aria-disabled")).toBeNull();
    card.update({
      state: resolves,
      linkText: "budget",
      details: { path: [], snippet: "Numbers." },
    });
    expect(card.element.getAttribute("aria-busy")).toBeNull();
    expect(card.element.textContent).toContain("Numbers.");
  });

  it("adds Use Current Title to ⋯ once the details arrive", () => {
    const { card, items } = make({ details: null });
    expect(items().map((item) => item.textContent)).toEqual([
      "Open in New Tab",
      "Remove Link",
    ]);
    card.update({ state: resolves, linkText: "budget", details: { path: [] } });
    expect(items().map((item) => item.textContent)).toEqual([
      "Open in New Tab",
      "Use Current Title",
      "Remove Link",
    ]);
  });
});

describe("the ⋯ menu", () => {
  it("opens on Enter (a keyboard click) at the first item, on ↑ at the last", () => {
    const { more, menu, items } = make();
    if (!more || !menu) throw new Error("no ⋯");
    expect(menu.hidden).toBe(true);
    more.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(menu.hidden).toBe(false);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.getAttribute("aria-controls")).toBe(menu.id);
    expect(document.activeElement).toBe(items()[0] ?? null);
    key(menu, "Escape");
    key(more, "ArrowUp");
    expect(document.activeElement).toBe(items().at(-1) ?? null);
  });

  it("opens on a pointer click with no item highlighted", () => {
    const { more, menu } = make();
    more?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(document.activeElement).toBe(menu);
  });

  it("moves with ↑ ↓ Home End and wraps", () => {
    const { more, menu, items } = make();
    if (!more || !menu) throw new Error("no ⋯");
    key(more, "ArrowDown");
    const list = items();
    key(menu, "ArrowDown");
    expect(document.activeElement).toBe(list[1] ?? null);
    key(menu, "End");
    expect(document.activeElement).toBe(list.at(-1) ?? null);
    key(menu, "ArrowDown");
    expect(document.activeElement).toBe(list[0] ?? null);
    key(menu, "ArrowUp");
    expect(document.activeElement).toBe(list.at(-1) ?? null);
    key(menu, "Home");
    expect(document.activeElement).toBe(list[0] ?? null);
  });

  it("Esc closes only the menu and focuses ⋯; the next Esc reaches the card", () => {
    const { more, menu, handlers, card } = make();
    if (!more || !menu) throw new Error("no ⋯");
    const outside = mock(() => {});
    key(more, "ArrowDown");
    card.element.parentElement?.addEventListener("keydown", outside);
    key(menu, "Escape");
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(more);
    expect(handlers.dismiss).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    key(more, "Escape");
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);
    card.element.parentElement?.removeEventListener("keydown", outside);
  });

  it("Tab closes the menu and moves on from ⋯; Shift+Tab goes back", () => {
    const { more, menu, card } = make();
    if (!more || !menu) throw new Error("no ⋯");
    key(more, "ArrowDown");
    key(menu, "Tab");
    expect(menu.hidden).toBe(true);
    // ⋯ is last: the dialog's cycle wraps to Open.
    expect(document.activeElement).toBe(
      card.element.querySelector(".is-primary"),
    );
    key(more, "ArrowDown");
    key(menu, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(card.element.querySelector(".is-copy"));
  });

  it("runs the item on Enter and closes", () => {
    const { more, menu, items, handlers } = make();
    if (!more || !menu) throw new Error("no ⋯");
    key(more, "ArrowDown");
    key(menu, "End");
    key(menu, "Enter");
    expect(handlers.removeLink).toHaveBeenCalledTimes(1);
    expect(menu.hidden).toBe(true);
    expect(items()).toHaveLength(3);
  });

  it("separates the groups and keeps Remove Link last, never red", () => {
    const { menu } = make({
      state: { state: "in_trash", docId: "d", title: "Q4 budget", tocId: null },
    });
    const children = [...(menu?.children ?? [])].map(
      (child) => child.getAttribute("role") + ":" + (child.textContent ?? ""),
    );
    expect(children).toEqual([
      "menuitem:Open in New Tab",
      "menuitem:Restore",
      "separator:",
      "menuitem:Use Current Title",
      "separator:",
      "menuitem:Remove Link",
    ]);
    const remove = menu?.lastElementChild;
    expect(remove?.className).not.toContain("destructive");
  });
});

describe("the phone sheet's rows (§4.5a Phone)", () => {
  const handlers = {
    open() {},
    copy() {},
    restore() {},
    useCurrentTitle() {},
    removeLink() {},
  };
  const labels = (state: LinkState, editable: boolean, linkText = "budget") =>
    sheetGroups(
      { state, linkText, details: { path: [] } },
      handlers,
      editable,
    ).map((group) => group.map((action) => action.label));

  it("lists every action as rows in the spec's order and groups", () => {
    expect(
      labels(
        { state: "in_trash", docId: "d", title: "Q4 budget", tocId: null },
        true,
      ),
    ).toEqual([
      ["Open", "Copy Link", "Open in New Tab", "Restore"],
      ["Use Current Title"],
      ["Remove Link"],
    ]);
  });

  it("keeps only the ways to open when read-only", () => {
    expect(labels(resolves, false)).toEqual([
      ["Open", "Copy Link", "Open in New Tab"],
    ]);
  });

  it("goes to a section on here# links", () => {
    expect(labels({ state: "here", tocId: "t" }, true)).toEqual([
      ["Go to Section", "Copy Link"],
      ["Remove Link"],
    ]);
  });

  it("offers only Remove Link on a not-available link, and nothing read-only", () => {
    expect(labels({ state: "not_in_library" }, true)).toEqual([
      ["Remove Link"],
    ]);
    expect(labels({ state: "not_in_library" }, false)).toEqual([]);
  });
});

describe("review fixes (#237)", () => {
  it("names each footer control by data-action", () => {
    const { card } = make();
    const actions = [
      ...card.element.querySelectorAll<HTMLElement>(".doc-link-card-btn"),
    ].map((button) => button.dataset.action);
    expect(actions).toEqual(["open", "copy", "more"]);
  });

  it("Esc hides a showing tooltip first, without closing the card", () => {
    const { card, handlers, more } = make();
    const tip = document.createElement("div");
    tip.className = "floating-tooltip visible";
    document.body.append(tip);
    const outside = mock(() => {});
    card.element.parentElement?.addEventListener("keydown", outside);
    try {
      more?.focus();
      if (more) key(more, "Escape");
      expect(handlers.dismiss).not.toHaveBeenCalled();
      expect(outside).not.toHaveBeenCalled();
    } finally {
      tip.remove();
      card.element.parentElement?.removeEventListener("keydown", outside);
    }
    if (more) key(more, "Escape");
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);
  });

  it("removes the menu's card listener on a rebuild and on destroy", () => {
    const added = new Map<string, number>();
    const original = HTMLElement.prototype.addEventListener;
    const originalRemove = HTMLElement.prototype.removeEventListener;
    const count = (type: string, delta: number) =>
      added.set(type, (added.get(type) ?? 0) + delta);
    HTMLElement.prototype.addEventListener = function (
      this: HTMLElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (this.classList.contains("doc-link-card")) count(type, 1);
      return (original as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof original;
    HTMLElement.prototype.removeEventListener = function (
      this: HTMLElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (this.classList.contains("doc-link-card")) count(type, -1);
      return (originalRemove as (...a: unknown[]) => void).call(
        this,
        type,
        ...rest,
      );
    } as typeof originalRemove;
    try {
      const { card } = make({ details: null });
      // Details arrive with Use Current Title: ⋯ is rebuilt.
      card.update({
        state: resolves,
        linkText: "budget",
        details: { path: [] },
      });
      expect(added.get("pointerdown")).toBe(1);
      card.destroy();
      expect(added.get("pointerdown")).toBe(0);
      expect(added.get("keydown")).toBe(0);
    } finally {
      HTMLElement.prototype.addEventListener = original;
      HTMLElement.prototype.removeEventListener = originalRemove;
    }
  });
});
