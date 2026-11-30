import { describe, expect, it } from "bun:test";

import {
  loadFoldedIds,
  saveFoldedIds,
} from "@/extensions/heading-fold/helpers/fold-storage";

describe("fold-storage", () => {
  it("saveFoldedIds + loadFoldedIds → roundtrip Set<string>", () => {
    const key = "folds-doc-1";
    const ids = new Set(["a", "b", "c"]);
    saveFoldedIds(key, ids);
    expect(localStorage.getItem(key)).toBe('["a","b","c"]');
    expect(loadFoldedIds(key)).toEqual(ids);
  });

  it("loadFoldedIds with no stored data → empty set", () => {
    expect(loadFoldedIds("folds-nonexistent")).toEqual(new Set());
  });

  it("loadFoldedIds with corrupted JSON → empty set (graceful fallback)", () => {
    const key = "folds-corrupt-doc";
    localStorage.setItem(key, "not valid json {{{");
    expect(loadFoldedIds(key)).toEqual(new Set());
  });

  it("different keys → independent storage", () => {
    saveFoldedIds("folds-doc-a", new Set(["id1"]));
    saveFoldedIds("folds-doc-b", new Set(["id2"]));
    expect(loadFoldedIds("folds-doc-a")).toEqual(new Set(["id1"]));
    expect(loadFoldedIds("folds-doc-b")).toEqual(new Set(["id2"]));
  });

  it("save empty set → removes from localStorage", () => {
    const key = "folds-doc-empty";
    saveFoldedIds(key, new Set(["x"]));
    expect(localStorage.getItem(key)).not.toBeNull();
    saveFoldedIds(key, new Set());
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("non-string values in array → filtered out", () => {
    const key = "folds-doc-filter";
    localStorage.setItem(
      key,
      JSON.stringify(["valid", 123, null, { foo: 1 }, "also-valid"]),
    );
    expect(loadFoldedIds(key)).toEqual(new Set(["valid", "also-valid"]));
  });
});
