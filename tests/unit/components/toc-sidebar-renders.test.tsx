/**
 * The outline re-renders only the rows whose heading changed (spike B0,
 * LD1). Every outline rebuild hands over new item objects (fresh positions
 * and nodes), and a plain `memo` re-rendered every row on every rebuild:
 * at 8 MiB, 5,373 rows several times a second while typing in a heading.
 * Each row calls `useSortable` once per render, so counting its calls
 * counts row renders.
 */
import { afterEach, beforeAll, describe, expect, it, mock } from "bun:test";

import type { TableOfContentData } from "@tiptap/extension-table-of-contents";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let rowRenders = 0;
const realSortable = await import("@dnd-kit/sortable");
// Kept before mocking: `mock.module` swaps the live namespace's exports.
const { useSortable } = realSortable;
mock.module("@dnd-kit/sortable", () => ({
  ...realSortable,
  useSortable: (...args: Parameters<typeof useSortable>) => {
    rowRenders++;
    return useSortable(...args);
  },
}));

let TocSidebar: typeof import("@/components/toc-sidebar/toc-sidebar").TocSidebar;
beforeAll(async () => {
  ({ TocSidebar } = await import("@/components/toc-sidebar/toc-sidebar"));
});

type Item = TableOfContentData[number];

/** New objects every call, as a rebuild makes them. */
function items(
  count: number,
  edit: (item: Item, index: number) => Partial<Item> = () => ({}),
): TableOfContentData {
  return Array.from({ length: count }, (_, index) => {
    const item = {
      id: `h${index}`,
      level: index === 0 ? 1 : 2 + (index % 3),
      originalLevel: index === 0 ? 1 : 2 + (index % 3),
      itemIndex: index + 1,
      textContent: `Heading ${index}`,
      pos: index * 100 + Math.random(),
      isActive: false,
      isScrolledOver: false,
    } as unknown as Item;
    return { ...item, ...edit(item, index) } as Item;
  });
}

let root: Root | null = null;
let container: HTMLElement | null = null;
const FOLDED = new Set<string>();
const noop = () => {};

function render(list: TableOfContentData) {
  act(() => {
    root?.render(
      createElement(TocSidebar, {
        items: list,
        editor: null,
        foldedIds: FOLDED,
        onToggleFold: noop,
      }),
    );
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const COUNT = Number(process.env.ROWS ?? 300);

describe("outline row renders", () => {
  function mount(count: number) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    render(items(count));
    expect(rowRenders).toBeGreaterThanOrEqual(count);
    rowRenders = 0;
  }

  it("re-renders no row when a rebuild changes only positions", () => {
    mount(COUNT);
    render(items(COUNT));
    expect(rowRenders).toBe(0);
  });

  it("re-renders only the heading whose text changed", () => {
    mount(COUNT);
    render(
      items(COUNT, (_, index) =>
        index === 0 ? { textContent: "Heading 0, renamed" } : {},
      ),
    );
    expect(rowRenders).toBe(1);
    expect(container?.textContent).toContain("Heading 0, renamed");
  });

  it("re-renders the two rows whose active state moved", () => {
    mount(COUNT);
    render(
      items(COUNT, (_, index) => (index === 10 ? { isActive: true } : {})),
    );
    rowRenders = 0;
    render(
      items(COUNT, (_, index) => (index === 11 ? { isActive: true } : {})),
    );
    expect(rowRenders).toBe(2);
  });
});
