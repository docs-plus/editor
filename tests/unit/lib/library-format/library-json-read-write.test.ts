/**
 * `library.json` v1 (LJ1): the writer is canonical and only writes what
 * the reader reads; the reader treats the file as untrusted input (size,
 * encoding, format, every value, every reference) and ignores keys it
 * doesn't know, derived and platform-only columns included.
 */
import { describe, expect, it } from "bun:test";

import { readLibraryJson } from "@/lib/library-format/read";
import {
  LIBRARY_JSON_LIMITS,
  type LibraryJson,
  LibraryJsonError,
} from "@/lib/library-format/schema";
import {
  canonicalLibraryJson,
  writeLibraryJson,
} from "@/lib/library-format/write";
import { hex, richLibraryJson } from "@/tests/helpers/library-json-fixture";

/** The error `fn` throws (fails the test if it doesn't throw one). */
function caught(fn: () => unknown): LibraryJsonError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(LibraryJsonError);
    return error as LibraryJsonError;
  }
  throw new Error("expected a LibraryJsonError");
}

/** The rich fixture as plain JSON, changed by `edit`, then read. */
function readEdited(edit: (raw: LibraryJson) => void) {
  const raw = JSON.parse(JSON.stringify(richLibraryJson()));
  edit(raw);
  return () => readLibraryJson(JSON.stringify(raw));
}

describe("writeLibraryJson", () => {
  it("round-trips: read(write(x)) is x in canonical order", () => {
    const library = richLibraryJson();
    const text = writeLibraryJson(library);
    const { library: read, warnings } = readLibraryJson(text);
    expect(warnings).toEqual([]);
    expect(read).toEqual(canonicalLibraryJson(library));
    expect(writeLibraryJson(read)).toBe(text);
  });

  it("gives the same bytes whatever order the rows come in", () => {
    const library = richLibraryJson();
    const shuffled: LibraryJson = {
      ...library,
      folders: [...library.folders].reverse(),
      tags: [...library.tags].reverse(),
      docs: [...library.docs]
        .reverse()
        .map((doc) => ({ ...doc, tags: [...doc.tags].reverse() })),
      blobs: [...library.blobs].reverse(),
      doc_blobs: [...library.doc_blobs].reverse(),
    };
    expect(writeLibraryJson(shuffled)).toBe(writeLibraryJson(library));
  });

  it("writes keys in CARRIED_FIELDS order and ends with a newline", () => {
    const text = writeLibraryJson(richLibraryJson());
    expect(text.endsWith("}\n")).toBe(true);
    const top = Object.keys(JSON.parse(text));
    expect(top).toEqual([
      "format",
      "library_id",
      "exported_at",
      "folders",
      "tags",
      "docs",
      "blobs",
      "doc_blobs",
    ]);
    expect(Object.keys(JSON.parse(text).docs[0]).slice(-4)).toEqual([
      "tags",
      "view",
      "import_source",
      "file",
    ]);
  });

  it("refuses to write a library the reader would refuse", () => {
    const library = richLibraryJson();
    library.docs[1].link_key = library.docs[0].link_key;
    const error = caught(() => writeLibraryJson(library));
    expect(error.code).toBe("invalid");
    expect(error.problems.join("\n")).toContain("appears twice");
  });
});

describe("readLibraryJson: envelope", () => {
  it("refuses a higher format as too_new, before any other check", () => {
    const error = caught(() =>
      readLibraryJson(JSON.stringify({ format: 2, docs: "whatever" })),
    );
    expect(error.code).toBe("too_new");
    expect(error.message).toContain("newer TinyDocy");
  });

  it("refuses a missing, lower or non-integer format as invalid", () => {
    for (const format of [undefined, 0, 1.5, "1", null]) {
      const error = caught(readEdited((raw) => Object.assign(raw, { format })));
      expect(error.code).toBe("invalid");
    }
  });

  it("refuses text and bytes over the size limit without parsing them", () => {
    const big = " ".repeat(LIBRARY_JSON_LIMITS.maxBytes + 1);
    expect(caught(() => readLibraryJson(big)).code).toBe("too_large");
    expect(
      caught(() =>
        readLibraryJson(new Uint8Array(LIBRARY_JSON_LIMITS.maxBytes + 1)),
      ).code,
    ).toBe("too_large");
  });

  it("refuses non-JSON, non-UTF-8 and non-object input", () => {
    expect(caught(() => readLibraryJson("{")).code).toBe("not_json");
    expect(
      caught(() => readLibraryJson(new Uint8Array([0x7b, 0xff, 0x7d]))).code,
    ).toBe("not_json");
    expect(caught(() => readLibraryJson("[]")).code).toBe("invalid");
    expect(caught(() => readLibraryJson("null")).code).toBe("invalid");
    expect(caught(() => readLibraryJson("[".repeat(200_000))).code).toBe(
      "not_json",
    );
  });

  it("reads UTF-8 bytes with a byte-order mark", () => {
    const text = writeLibraryJson(richLibraryJson());
    const bytes = new TextEncoder().encode(`\uFEFF${text}`);
    expect(readLibraryJson(bytes).library.docs).toHaveLength(6);
  });

  it("reports at most LIMITS.problems problems and counts the rest", () => {
    const error = caught(
      readEdited((raw) => {
        for (const doc of raw.docs)
          Object.assign(doc, {
            link_key: "x",
            lineage: "y",
            id: "../../z",
            file: "/etc/passwd",
            schema: -1,
            created_at: "yesterday",
            kind: "canvas",
            pinned: 1,
            title: 5,
          });
      }),
    );
    expect(error.problems).toHaveLength(LIBRARY_JSON_LIMITS.problems);
    expect(error.message).toMatch(/and \d+ more/);
  });
});

describe("readLibraryJson: tolerant of unknown keys", () => {
  it("ignores unknown keys at every level", () => {
    const { library } = readEdited((raw) => {
      Object.assign(raw, { future: { anything: true } });
      Object.assign(raw.folders[0], { colour: "blue" });
      Object.assign(raw.docs[0], { emoji: "🙂" });
      Object.assign(raw.docs[0].view as object, { zoom: 2 });
      Object.assign(raw.tags[0], { icon: "star" });
      Object.assign(raw.blobs[0], { alt: "x" });
      Object.assign(raw.doc_blobs[0], { note: "x" });
    })();
    expect(library).toEqual(richLibraryJson());
  });

  it("never takes derived, platform-only or sentinel columns from the file", () => {
    const { library } = readEdited((raw) => {
      Object.assign(raw.docs[0], {
        title_key: "evil",
        head_seq: 99,
        derived_seq: 99,
        links_hash: "h",
        headings_hash: "h",
        snippet: "s",
        size_bytes: 1,
        mirrored_at: 1,
        exported_at: 1,
        md_at: 1,
        stale: 0,
        list_key: ["", ""],
      });
      Object.assign(raw.tags[0], { name_key: "evil", id: "tag-id" });
      Object.assign(raw.folders[0], { parent_key: "" });
    })();
    const doc = library.docs.find((d) => d.id === "doc-1") as object;
    for (const key of ["title_key", "head_seq", "snippet", "mirrored_at"])
      expect(doc).not.toHaveProperty(key);
    expect(library.tags[0]).not.toHaveProperty("name_key");
    expect(library.tags[0]).not.toHaveProperty("id");
  });

  it("never reads keys from the prototype chain, and drops __proto__", () => {
    const text = writeLibraryJson(richLibraryJson()).replace(
      '"format": 1,',
      '"format": 1, "__proto__": { "polluted": true },',
    );
    const { library } = readLibraryJson(text);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(library)).toBe(Object.prototype);
    expect(Object.hasOwn(library, "__proto__")).toBe(false);
  });

  it("reads view and import_source as null when absent", () => {
    const { library } = readEdited((raw) => {
      const doc: Partial<LibraryJson["docs"][number]> = raw.docs[0];
      delete doc.view;
      delete doc.import_source;
    })();
    const doc = library.docs.find((d) => d.id === "doc-1");
    expect(doc?.view).toBeNull();
    expect(doc?.import_source).toBeNull();
  });
});

describe("readLibraryJson: cosmetic values read as unset, with a warning", () => {
  it("tag colours, folder list choices, width and place", () => {
    const { library, warnings } = readEdited((raw) => {
      raw.tags[0].color = "url(javascript:alert(1))";
      Object.assign(raw.folders[0], { sort: 42, view: "x".repeat(65) });
      Object.assign(raw.docs[0].view as object, {
        width: "huge",
        place: "line\nbreak",
      });
    })();
    expect(warnings).toHaveLength(5);
    const cafe = library.tags.find((t) => t.name === "Café");
    expect(cafe?.color).toBeNull();
    const work = library.folders.find((f) => f.id === "f1");
    expect([work?.sort, work?.view, work?.group]).toEqual([null, null, "date"]);
    const doc = library.docs.find((d) => d.id === "doc-1");
    expect(doc?.view).toEqual({
      width: null,
      place: null,
      remote_images: true,
    });
  });
});

describe("readLibraryJson: invalid files", () => {
  const cases: [string, (raw: LibraryJson) => void, string][] = [
    ["a malformed link_key", (r) => (r.docs[0].link_key = "ABC"), "link_key"],
    ["a malformed lineage", (r) => (r.docs[0].lineage = "x"), "lineage"],
    ["an unsafe id", (r) => (r.docs[0].id = "../x"), ".id"],
    [
      "a kind it doesn't know",
      (r) => Object.assign(r.docs[0], { kind: "canvas" }),
      "kind",
    ],
    [
      "pinned as a number",
      (r) => Object.assign(r.docs[0], { pinned: 1 }),
      "pinned",
    ],
    ["a negative time", (r) => (r.docs[0].created_at = -1), "created_at"],
    ["a float time", (r) => (r.docs[0].modified_at = 1.5), "modified_at"],
    ["a title too long", (r) => (r.docs[0].title = "x".repeat(201)), "title"],
    ["a control character", (r) => (r.folders[0].name = "a\u0000b"), "name"],
    ["a missing list", (r) => delete (r as Partial<LibraryJson>).tags, "tags"],
    ["a list as an object", (r) => Object.assign(r, { docs: {} }), "docs"],
    [
      "duplicate document ids",
      (r) => (r.docs[1].id = r.docs[0].id),
      "appears twice",
    ],
    [
      "duplicate link keys",
      (r) => (r.docs[1].link_key = r.docs[0].link_key),
      "appears twice",
    ],
    [
      "duplicate files",
      (r) => (r.docs[1].file = r.docs[0].file),
      "appears twice",
    ],
    [
      "a document in a folder not in the file",
      (r) => (r.docs[0].folder_id = "nope"),
      "not in the file",
    ],
    [
      "trashed_from a folder not in the file",
      (r) => (r.docs[4].trashed_from = "nope"),
      "not in the file",
    ],
    [
      "Trash columns without trashed_at",
      (r) => (r.docs[0].trash_group = "g9"),
      "without trashed_at",
    ],
    [
      "a parent not in the file",
      (r) => (r.folders[1].parent_id = "nope"),
      "not in the file",
    ],
    ["a folder cycle", (r) => (r.folders[0].parent_id = "f2"), "folder cycle"],
    [
      "a folder that is its own parent",
      (r) => (r.folders[0].parent_id = "f1"),
      "folder cycle",
    ],
    [
      "folders nested five levels",
      (r) => r.folders.push({ ...r.folders[3], id: "f7", parent_id: "f4" }),
      "deeper than 4",
    ],
    [
      "a tag name that isn't clean",
      (r) => (r.tags[0].name = "  spaced  "),
      "name",
    ],
    [
      "two tags with one name key",
      (r) => (r.tags[1].name = "cafe"),
      "name key",
    ],
    [
      "a document tag not in tags",
      (r) => r.docs[0].tags.push("missing"),
      "is not in tags",
    ],
    [
      "a document tag twice",
      (r) => r.docs[0].tags.push("urgent"),
      "appears twice",
    ],
    [
      "more than 20 tags on a document",
      (r) => (r.docs[0].tags = Array.from({ length: 21 }, () => "urgent")),
      "more than 20",
    ],
    [
      "an image row for a document not in the file",
      (r) => (r.doc_blobs[0].doc_id = "doc-99"),
      "not in the file",
    ],
    [
      "an image row for a blob not in the file",
      (r) => (r.doc_blobs[0].hash = hex(9, 64)),
      "not in the file",
    ],
    ["a bad blob hash", (r) => (r.blobs[0].hash = "abc"), "hash"],
    ["a bad mime type", (r) => (r.blobs[0].mime = "text/<b>"), "mime"],
    [
      "remote_images as a string",
      (r) => Object.assign(r.docs[0].view as object, { remote_images: "yes" }),
      "remote_images",
    ],
    [
      "a repeated import source (root and path)",
      (r) =>
        Object.assign(r.docs[5], {
          import_source: { ...r.docs[1].import_source },
        }),
      "import source",
    ],
    [
      "pinned without a pin_key",
      (r) => Object.assign(r.docs[2], { pinned: true, pin_key: null }),
      "pinned and pin_key disagree",
    ],
    [
      "a pin_key on an unpinned document",
      (r) => Object.assign(r.docs[2], { pinned: false, pin_key: "p9" }),
      "pinned and pin_key disagree",
    ],
    [
      "two files that differ only by case",
      (r) => (r.docs[1].file = "Documents/DOC-1.tinydoc"),
      "appears twice",
    ],
    [
      "a lone surrogate in a title",
      (r) => (r.docs[0].title = "broken \ud800 title"),
      "title",
    ],
    [
      "a lone surrogate in a tag name",
      (r) => {
        r.tags[2].name = "tag \udc00";
        r.docs[1].tags = ["tag \udc00"];
      },
      "name",
    ],
    [
      "an uppercase lineage",
      (r) => (r.docs[0].lineage = "ABCDEF00-0000-4000-8000-0000000000AB"),
      "lineage",
    ],
    [
      "a view that is a list",
      (r) => Object.assign(r.docs[0], { view: [] }),
      "view",
    ],
  ];

  it.each(cases)("refuses %s", (_name, edit, message) => {
    const error = caught(readEdited(edit));
    expect(error.code).toBe("invalid");
    expect(error.problems.join("\n")).toContain(message);
  });

  it.each([
    "../escape.tinydoc",
    "Documents/../../escape.tinydoc",
    "/abs/path.tinydoc",
    "C:/win.tinydoc",
    "Documents\\win.tinydoc",
    "Documents//empty.tinydoc",
    "Documents/./dot.tinydoc",
    "Documents/a.exe",
    "",
    `Documents/${"x".repeat(1100)}.tinydoc`,
    "Documents/new\nline.tinydoc",
  ])("refuses the file path %p", (file) => {
    const error = caught(readEdited((raw) => (raw.docs[0].file = file)));
    expect(error.problems.join("\n")).toContain("docs[0].file");
  });

  it("refuses a list over its count limit", () => {
    const error = caught(
      readEdited((raw) => {
        raw.tags = Array.from(
          { length: LIBRARY_JSON_LIMITS.tags + 1 },
          (_, i) => ({ name: `t${i}`, color: null, created_at: 0 }),
        );
      }),
    );
    expect(error.problems.join("\n")).toContain("more than");
  });
});
