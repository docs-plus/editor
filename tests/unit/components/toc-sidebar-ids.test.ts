/**
 * The outline never hands dnd-kit a heading without an id: a document
 * stored without `data-toc-id`s (an import before P2.8b's fix, a file from
 * elsewhere) crashed `SortableContext` ("Cannot use 'in' operator to
 * search for 'id' in null") and took the editor down with it.
 */
import { expect, test } from "bun:test";

import type { TableOfContentData } from "@tiptap/extension-table-of-contents";

import { filterItemsByFoldState } from "@/components/toc-sidebar/toc-sidebar";

const item = (id: string | null, level: number) =>
  ({
    id,
    level,
    textContent: String(id),
  }) as unknown as TableOfContentData[number];

test("headings without an id are left out of the outline", () => {
  const items = [item("title", 1), item(null, 2), item("b", 2), item("", 3)];
  const { visible, foldableIds } = filterItemsByFoldState(items, new Set());
  expect(visible.map((entry) => entry.id)).toEqual(["title", "b"]);
  expect([...foldableIds].every((id) => typeof id === "string" && id)).toBe(
    true,
  );
});

test("a title without an id doesn't cost the first section its fold control", () => {
  const items = [item(null, 1), item("a", 2), item("b", 3)];
  const { visible, foldableIds } = filterItemsByFoldState(items, new Set());
  expect(visible.map((entry) => entry.id)).toEqual(["a", "b"]);
  expect([...foldableIds]).toEqual(["a"]);
});
