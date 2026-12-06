/**
 * The showcase's entries in the shared tab list (`global-tabs`: Y.Array
 * `tabs`, Y.Map `meta`), written as `GlobalTabsIndex` writes them. Only
 * showcase entries are inserted, renamed, moved or deduplicated:
 * Playground and visitors' tabs keep their Yjs items and their order.
 */
import type * as Y from "yjs";

import { PLAYGROUND_ID } from "@/lib/constants";
import { findRawTabIndex } from "@/lib/tab-api";
import { isTab, MAX_TAB_TITLE_LENGTH, type Tab } from "@/lib/tab-entry";

export interface ShowcaseTab {
  id: string;
  title: string;
}

export interface TabsChange {
  added: string[];
  renamed: string[];
  /** True when `reset` put the showcase tabs back in story order. */
  reordered: boolean;
  /** Extra copies of a showcase tab removed. */
  duplicates: number;
  /** The list was empty and never seeded: Playground was listed first. */
  bootstrapped: boolean;
}

/** Raw indices of every entry whose id is `id`, ascending. */
function indicesOf(raw: readonly unknown[], id: string): number[] {
  return raw.flatMap((entry, i) =>
    isTab(entry) && entry.id === id ? [i] : [],
  );
}

/** Where the showcase block starts: right after Playground, else first. */
function blockStart(raw: readonly unknown[]): number {
  return findRawTabIndex(raw, PLAYGROUND_ID) + 1;
}

/**
 * Lists every showcase document after Playground, in story order, in one
 * transaction. A missing tab goes right after the showcase tab before it
 * (or after Playground); a listed one keeps its place and gets the
 * current title. With `reset`, the showcase tabs move back to right
 * after Playground, in story order. An empty, never-bootstrapped list is
 * bootstrapped as a client would (Playground first), without the client's
 * extra Untitled tab.
 */
export function syncShowcaseTabs(
  tabsDoc: Y.Doc,
  showcase: readonly ShowcaseTab[],
  { reset = false, now = Date.now() }: { reset?: boolean; now?: number } = {},
): TabsChange {
  const tabs = tabsDoc.getArray<unknown>("tabs");
  const meta = tabsDoc.getMap<unknown>("meta");
  const change: TabsChange = {
    added: [],
    renamed: [],
    reordered: false,
    duplicates: 0,
    bootstrapped: false,
  };
  const entry = (item: ShowcaseTab, createdAt: number): Tab => ({
    id: item.id,
    title: item.title.slice(0, MAX_TAB_TITLE_LENGTH),
    createdAt,
  });

  tabsDoc.transact(() => {
    if (tabs.length === 0 && !meta.get("bootstrapped")) {
      meta.set("bootstrapped", true);
      tabs.insert(0, [
        { id: PLAYGROUND_ID, title: "Playground", createdAt: 0 },
      ]);
      change.bootstrapped = true;
    }

    // Extra copies of our own tabs (an offline client re-adding one).
    for (const item of showcase) {
      const extra = indicesOf(tabs.toArray(), item.id).slice(1).reverse();
      for (const i of extra) tabs.delete(i, 1);
      change.duplicates += extra.length;
    }

    if (reset && !inStoryOrder(tabs.toArray(), showcase)) {
      const listed = new Map<string, number>();
      for (const i of showcase
        .map((item) => findRawTabIndex(tabs.toArray(), item.id))
        .filter((i) => i >= 0)
        .sort((a, b) => b - a)) {
        const existing = tabs.get(i) as Tab;
        listed.set(existing.id, existing.createdAt);
        tabs.delete(i, 1);
      }
      tabs.insert(
        blockStart(tabs.toArray()),
        showcase.map((item) => entry(item, listed.get(item.id) ?? now)),
      );
      for (const item of showcase) {
        if (!listed.has(item.id)) change.added.push(item.id);
      }
      change.reordered = true;
      return;
    }

    showcase.forEach((item, order) => {
      const raw = tabs.toArray();
      const at = findRawTabIndex(raw, item.id);
      if (at >= 0) {
        const existing = raw[at] as Tab;
        const next = entry(item, existing.createdAt);
        if (existing.title === next.title) return;
        tabs.delete(at, 1);
        tabs.insert(at, [next]);
        change.renamed.push(item.id);
        return;
      }
      const before = showcase
        .slice(0, order)
        .map((prev) => findRawTabIndex(raw, prev.id))
        .filter((i) => i >= 0);
      const insertAt = before.length
        ? Math.max(...before) + 1
        : blockStart(raw);
      tabs.insert(insertAt, [entry(item, now)]);
      change.added.push(item.id);
    });
  });
  return change;
}

/** Showcase tabs right after Playground, all listed, in story order. */
export function inStoryOrder(
  raw: readonly unknown[],
  showcase: readonly ShowcaseTab[],
): boolean {
  const start = blockStart(raw);
  return showcase.every((item, i) => {
    const at = raw[start + i];
    return isTab(at) && at.id === item.id;
  });
}
