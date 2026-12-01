/**
 * The import manifest (IM1; onboarding §4.3, §4.7): hostile names become
 * safe relative paths or nothing, skipped entries, kinds and caps.
 */
import { describe, expect, test } from "bun:test";

import {
  cleanImportPath,
  entryKindOf,
  isSkippedPath,
  kindLabelOf,
  MAX_BYTES_BY_KIND,
  nameFromSegment,
} from "@/lib/import/manifest";

describe("cleanImportPath", () => {
  test("keeps ordinary relative paths", () => {
    expect(cleanImportPath("Notes/Trip.md")).toBe("Notes/Trip.md");
  });

  test("never climbs or roots: .., ., absolute paths and drive letters go", () => {
    expect(cleanImportPath("../../etc/passwd")).toBe("etc/passwd");
    expect(cleanImportPath("/etc/passwd")).toBe("etc/passwd");
    expect(cleanImportPath("a/./b/../c.md")).toBe("a/b/c.md");
    expect(cleanImportPath("C:\\Users\\me\\note.md")).toBe("Users/me/note.md");
  });

  test("backslashes are separators; NUL, controls and bidi overrides are removed", () => {
    expect(cleanImportPath("dir\\x.md")).toBe("dir/x.md");
    expect(cleanImportPath("a\u0000b.md")).toBe("ab.md");
    expect(cleanImportPath("\u202Eevil\u202C.md")).toBe("evil.md");
  });

  test("nothing left, or too deep, is null; long segments are cut", () => {
    expect(cleanImportPath("../..")).toBeNull();
    expect(cleanImportPath("")).toBeNull();
    expect(cleanImportPath(Array(33).fill("d").join("/"))).toBeNull();
    expect(cleanImportPath(`${"x".repeat(300)}.md`)?.length).toBe(255);
  });
});

test("skipped entries: dot files and folders, macOS and Windows litter", () => {
  for (const path of [
    ".obsidian/app.json",
    "Vault/.trash/old.md",
    ".git/HEAD",
    ".DS_Store",
    "__MACOSX/x.md",
    "Thumbs.db",
  ])
    expect(isSkippedPath(path)).toBe(true);
  expect(isSkippedPath("Notes/a.md")).toBe(false);
});

test("kinds, caps and labels", () => {
  expect(entryKindOf("a.MD")).toBe("markdown");
  expect(entryKindOf("a.markdown")).toBe("markdown");
  expect(entryKindOf("a.txt")).toBe("text");
  expect(entryKindOf("a.tinydoc")).toBe("tinydoc");
  expect(entryKindOf("a.docx")).toBe("docx");
  expect(entryKindOf("a.jpeg")).toBe("image");
  expect(entryKindOf("a.pdf")).toBe("unsupported");
  expect(entryKindOf("noext")).toBe("unsupported");
  expect(MAX_BYTES_BY_KIND.markdown).toBe(1024 * 1024);
  expect(MAX_BYTES_BY_KIND.docx).toBe(50 * 1024 * 1024);
  expect(kindLabelOf("x.pdf")).toBe("PDF files");
  expect(nameFromSegment("Trip.md", true)).toBe("Trip");
  expect(nameFromSegment("  ", false)).toBe("Untitled");
});
