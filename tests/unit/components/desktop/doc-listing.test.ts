/**
 * `docListing` (#446): a document joined or made a moment ago is stored
 * before the library lists it. The window must wait for it, never call it
 * trashed; a document really in the Trash still says so.
 */
import { describe, expect, test } from "bun:test";

import { docListing } from "@/components/desktop/doc-listing";
import type { DocumentEntry } from "@/lib/platform/document-index";

const entry = (id: string): DocumentEntry => ({
  id,
  title: id,
  createdAt: 1,
});

const snapshot = (
  items: string[],
  trashed: string[] | undefined,
  ready = true,
) => ({
  ready,
  items: items.map(entry),
  trashed: trashed?.map(entry),
});

describe("docListing", () => {
  test("a document the library lists is listed", () => {
    expect(docListing(snapshot(["a"], []), "a", false)).toBe("listed");
  });

  test("a document in the Trash is trashed", () => {
    expect(docListing(snapshot([], ["a"]), "a", false)).toBe("trashed");
  });

  test("a document listed nowhere yet waits, never trashed (#446)", () => {
    expect(docListing(snapshot(["b"], ["c"]), "a", false)).toBe("unlisted");
  });

  test("the Playground and templates are listed though the lists skip them", () => {
    expect(docListing(snapshot([], []), "a", true)).toBe("listed");
  });

  test("before the library loads, nothing is held or trashed", () => {
    expect(docListing(snapshot([], ["a"], false), "a", false)).toBe("listed");
  });

  test("an index that doesn't list the Trash's documents calls a missing one trashed", () => {
    expect(docListing(snapshot([], undefined), "a", false)).toBe("trashed");
  });
});
