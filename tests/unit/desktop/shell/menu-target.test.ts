/** #216 review: with Settings focused, the menu acts on no document. */
import { expect, test } from "bun:test";

import { menuTarget } from "@/desktop/main/menu-target";

const doc = { id: 1 };
const settings = { id: 9 };
const isDocument = (id: number) => id === 1;

test("the focused document window", () => {
  expect(menuTarget(doc, isDocument, () => null)).toBe(doc);
});

test("a focused Settings window: no document", () => {
  expect(menuTarget(settings, isDocument, () => doc)).toBeNull();
});

test("nothing focused: the newest document window", () => {
  expect(menuTarget(null, isDocument, () => doc)).toBe(doc);
});
