"use client";

import type { TableOfContentData } from "@tiptap/extension-table-of-contents";
import { useCallback, useSyncExternalStore } from "react";

export type TocItem = TableOfContentData[number];

/** Everything one outline row shows. */
export interface OutlineRow {
  item: TocItem;
  idx: number;
  isTitle: boolean;
  isFoldable: boolean;
  isFolded: boolean;
  isDimmed: boolean;
  isPreviewMatch: boolean;
}

/** The item fields a row shows (its position, node and DOM never show). */
const ITEM_FIELDS = [
  "id",
  "textContent",
  "level",
  "isActive",
  "isScrolledOver",
] as const;

export function sameRow(a: OutlineRow, b: OutlineRow): boolean {
  return (
    a.idx === b.idx &&
    a.isTitle === b.isTitle &&
    a.isFoldable === b.isFoldable &&
    a.isFolded === b.isFolded &&
    a.isDimmed === b.isDimmed &&
    a.isPreviewMatch === b.isPreviewMatch &&
    ITEM_FIELDS.every((field) => a.item[field] === b.item[field])
  );
}

/**
 * The outline's rows by heading id, so each row re-renders on its own when
 * what it shows changes (spike B0, LD1). The dnd-kit tree above the rows
 * re-renders only when the list of ids or a drag changes: `DndContext`
 * hands every draggable a new `transform` object on each of its renders,
 * so re-rendering it re-renders every row, `memo` or not (5,373 rows at
 * 8 MiB, every time a heading's text changed).
 *
 * `stage` runs during the outline's render (so rows mounting in the same
 * pass read the new data) and keeps the previous object for an unchanged
 * row; `flush` runs in a layout effect and wakes only the changed rows,
 * once the render that staged the data has committed.
 */
export class OutlineRowStore {
  private rows = new Map<string, OutlineRow>();
  private staged: ReadonlyMap<string, OutlineRow> | null = null;
  private readonly changed = new Set<string>();
  private readonly listeners = new Map<string, Set<() => void>>();

  get(id: string): OutlineRow | undefined {
    return this.rows.get(id);
  }

  subscribe(id: string, listener: () => void): () => void {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(id);
    };
  }

  stage(next: ReadonlyMap<string, OutlineRow>): void {
    if (next === this.staged) return;
    this.staged = next;
    const rows = new Map<string, OutlineRow>();
    for (const [id, row] of next) {
      const previous = this.rows.get(id);
      if (previous && sameRow(previous, row)) {
        rows.set(id, previous);
      } else {
        rows.set(id, row);
        this.changed.add(id);
      }
    }
    for (const id of this.rows.keys()) if (!rows.has(id)) this.changed.add(id);
    this.rows = rows;
  }

  /** Wakes the changed rows once `committed`, the last staged data, has committed. */
  flush(committed: ReadonlyMap<string, OutlineRow>): void {
    // A newer render staged since; its own commit flushes.
    if (committed !== this.staged) return;
    const ids = [...this.changed];
    this.changed.clear();
    for (const id of ids)
      for (const listener of this.listeners.get(id) ?? []) listener();
  }
}

export function useOutlineRow(
  store: OutlineRowStore,
  id: string,
): OutlineRow | undefined {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(id, listener),
    [store, id],
  );
  const get = useCallback(() => store.get(id), [store, id]);
  return useSyncExternalStore(subscribe, get, get);
}
