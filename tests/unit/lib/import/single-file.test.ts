/**
 * P2.8b single-file import: the `TINYDOC2` codec and the converter that
 * turns `.md`, `.txt` and `.tinydoc` files into a fresh document state.
 */
import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { jsonToYDoc, yDocToJSON } from "@/lib/headless/headless-schema";
import {
  convertImportFile,
  filterAddresses,
  importKindOf,
  MAX_MARKDOWN_FILE_BYTES,
} from "@/lib/import/single-file";
import {
  decodeTinydoc,
  encodeTinydoc,
  TINYDOC_MAGIC,
} from "@/lib/tinydoc/format";

const LINEAGE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const text = (value: string) => new TextEncoder().encode(value);

function stateOf(json: JSONContent): Uint8Array {
  const doc = jsonToYDoc(json);
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

function jsonOf(state: Uint8Array): JSONContent {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  try {
    return yDocToJSON(doc);
  } finally {
    doc.destroy();
  }
}

const DOC: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Q4 plan" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "Ship it." }] },
  ],
};

/** A raw TINYDOC2 file with a hand-written header. */
function rawTinydoc(header: unknown, state: Uint8Array): Uint8Array {
  const json = text(JSON.stringify(header));
  const out = new Uint8Array(8 + 4 + json.length + 4 + state.length);
  const view = new DataView(out.buffer);
  out.set(text(TINYDOC_MAGIC), 0);
  view.setUint32(8, json.length, true);
  out.set(json, 12);
  view.setUint32(12 + json.length, state.length, true);
  out.set(state, 16 + json.length);
  return out;
}

describe("TINYDOC2 codec", () => {
  it("round-trips the state, lineage and schema", () => {
    const state = stateOf(DOC);
    const bytes = encodeTinydoc({ state, lineage: LINEAGE, schema: 0 });
    const decoded = decodeTinydoc(bytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.file.state).toEqual(state);
    expect(decoded.file.header).toMatchObject({
      v: 2,
      minReader: 2,
      enc: null,
      lineage: LINEAGE,
      schema: 0,
      assets: [],
    });
  });

  it("refuses a newer reader, encryption and another Yjs encoding", () => {
    const state = stateOf(DOC);
    const base = { v: 2, minReader: 2, enc: null, schema: 0 };
    expect(decodeTinydoc(rawTinydoc({ ...base, minReader: 3 }, state))).toEqual(
      {
        ok: false,
        error: "too_new",
      },
    );
    expect(
      decodeTinydoc(rawTinydoc({ ...base, enc: { alg: "x" } }, state)),
    ).toEqual({ ok: false, error: "too_new" });
    expect(
      decodeTinydoc(rawTinydoc({ ...base, yjs_encoding: 2 }, state)),
    ).toEqual({ ok: false, error: "too_new" });
    // Unknown keys are ignored.
    expect(decodeTinydoc(rawTinydoc({ ...base, future: true }, state)).ok).toBe(
      true,
    );
  });

  it("refuses damaged files without reading past the bytes", () => {
    const good = encodeTinydoc({
      state: stateOf(DOC),
      lineage: null,
      schema: 0,
    });
    const corrupt = { ok: false, error: "corrupt" } as const;
    expect(decodeTinydoc(text("TINYDOC1xxxx"))).toEqual(corrupt);
    expect(decodeTinydoc(good.slice(0, 10))).toEqual(corrupt);
    expect(decodeTinydoc(good.slice(0, good.length - 1))).toEqual(corrupt);
    // A header length far past the end of the file.
    const huge = good.slice();
    new DataView(huge.buffer).setUint32(8, 0xffffffff, true);
    expect(decodeTinydoc(huge)).toEqual(corrupt);
    expect(decodeTinydoc(rawTinydoc("not an object", stateOf(DOC)))).toEqual(
      corrupt,
    );
    expect(
      decodeTinydoc(
        rawTinydoc({ v: 2, minReader: 2, enc: null }, new Uint8Array()),
      ),
    ).toEqual(corrupt);
  });

  it("checks the state length against the cap before copying", () => {
    const bytes = encodeTinydoc({
      state: stateOf(DOC),
      lineage: null,
      schema: 0,
    });
    expect(decodeTinydoc(bytes, { maxStateBytes: 4 })).toEqual({
      ok: false,
      error: "too_large",
    });
  });

  it("drops a lineage that isn't a UUID", () => {
    const decoded = decodeTinydoc(
      rawTinydoc(
        { v: 2, minReader: 2, enc: null, lineage: "../x" },
        stateOf(DOC),
      ),
    );
    expect(decoded.ok && decoded.file.header.lineage).toBeNull();
  });
});

describe("importKindOf", () => {
  it("accepts only the single-file kinds", () => {
    expect(importKindOf("notes.md")).toBe("markdown");
    expect(importKindOf("NOTES.MARKDOWN")).toBe("markdown");
    expect(importKindOf("a.txt")).toBe("text");
    expect(importKindOf("q4.tinydoc")).toBe("tinydoc");
    expect(importKindOf("report.docx")).toBeNull();
    expect(importKindOf(".md")).toBeNull();
    expect(importKindOf("md")).toBeNull();
  });
});

describe("convertImportFile", () => {
  it("imports Markdown with its front matter", () => {
    const result = convertImportFile(
      "notes.md",
      text(
        "---\ntitle: Trip\ntags: [travel, '#japan']\ncreated: 2026-01-02\n---\n\nPack **light**.\n",
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.title).toBe("Trip");
    expect(result.file.tags).toEqual(["travel", "japan"]);
    expect(result.file.createdAt).toBe(Date.parse("2026-01-02"));
    expect(result.file.lineage).toBeNull();
    const json = jsonOf(result.file.state);
    expect(json.content?.[0]?.content?.[0]?.text).toBe("Trip");
    expect(JSON.stringify(json)).toContain('"bold"');
  });

  it("keeps the text of links with an unsafe address and drops such images", () => {
    const result = convertImportFile(
      "x.md",
      text(
        "# T\n\n[click](javascript:alert(1)) and [ok](https://example.com)\n\n![x](data:image/svg+xml;base64,PHN2Zz4=)\n",
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const json = JSON.stringify(jsonOf(result.file.state));
    expect(json).toContain("click");
    expect(json).not.toContain("javascript");
    expect(json).toContain("https://example.com");
    expect(json).not.toContain("svg");
    expect(result.file.removedLinks).toBe(1);
    expect(result.file.removedMedia).toBe(1);
  });

  it("imports plain text with the file name as the title", () => {
    const result = convertImportFile(
      "Shopping list.txt",
      text("﻿milk\neggs\r\n\r\nbread\u0007\n"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.title).toBe("Shopping list");
    const json = jsonOf(result.file.state);
    expect(json.content?.map((node) => node.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
    ]);
    expect(JSON.stringify(json)).not.toContain("\\u0007");
    expect(json.content?.[1]?.content?.map((n) => n.type)).toEqual([
      "text",
      "hardBreak",
      "text",
    ]);
  });

  it("refuses what isn't text, is too large or isn't supported", () => {
    expect(
      convertImportFile("a.md", new Uint8Array([0xff, 0xfe, 0x00])),
    ).toEqual({
      ok: false,
      failure: "corrupt",
    });
    expect(
      convertImportFile("a.md", new Uint8Array(MAX_MARKDOWN_FILE_BYTES + 1)),
    ).toEqual({ ok: false, failure: "too_large" });
    expect(convertImportFile("a.docx", text("x"))).toEqual({
      ok: false,
      failure: "unsupported",
    });
  });

  it("re-encodes a .tinydoc from a fresh document, without its history", () => {
    const source = jsonToYDoc(DOC);
    // Text typed and deleted again: it must not travel.
    const para = source.getXmlFragment("default").get(1) as Y.XmlElement;
    const run = para.get(0) as Y.XmlText;
    run.insert(0, "SECRET ");
    run.delete(0, "SECRET ".length);
    source.getMap("stray").set("k", "v");
    const state = Y.encodeStateAsUpdate(source);
    source.destroy();

    // The stray root makes the import guard refuse it as unknown content.
    expect(
      convertImportFile(
        "q.tinydoc",
        encodeTinydoc({ state, lineage: LINEAGE, schema: 0 }),
      ),
    ).toEqual({ ok: false, failure: "too_new" });

    const clean = jsonToYDoc(DOC);
    const p = clean.getXmlFragment("default").get(1) as Y.XmlElement;
    (p.get(0) as Y.XmlText).insert(0, "SECRET ");
    (p.get(0) as Y.XmlText).delete(0, "SECRET ".length);
    const withHistory = Y.encodeStateAsUpdate(clean);
    clean.destroy();
    const result = convertImportFile(
      "q.tinydoc",
      encodeTinydoc({ state: withHistory, lineage: LINEAGE, schema: 0 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.title).toBe("Q4 plan");
    expect(result.file.lineage).toBe(LINEAGE);
    expect(new TextDecoder().decode(result.file.state)).not.toContain("SECRET");
    expect(jsonOf(result.file.state).content?.[1]?.content?.[0]?.text).toBe(
      "Ship it.",
    );
  });

  it("refuses a .tinydoc from a newer document schema", () => {
    const bytes = encodeTinydoc({
      state: stateOf(DOC),
      lineage: null,
      schema: 7,
    });
    expect(convertImportFile("q.tinydoc", bytes)).toEqual({
      ok: false,
      failure: "too_new",
    });
  });

  it("refuses bytes that aren't Yjs inside a valid header", () => {
    const bytes = encodeTinydoc({
      state: new Uint8Array([255, 255, 255, 255, 1, 2, 3]),
      lineage: null,
      schema: 0,
    });
    expect(convertImportFile("q.tinydoc", bytes)).toEqual({
      ok: false,
      failure: "corrupt",
    });
  });
});

describe("assignHeadingIds", () => {
  it("gives every non-empty heading a unique outline id", () => {
    const result = convertImportFile("a.md", text("# A\n\n## B\n\n## B\n"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = (jsonOf(result.file.state).content ?? [])
      .filter((node) => node.type === "heading")
      .map((node) => node.attrs?.["data-toc-id"]);
    expect(ids).toHaveLength(3);
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(
      true,
    );
    expect(new Set(ids).size).toBe(3);
  });
});

describe("filterAddresses", () => {
  it("keeps web links and https media, and nothing else", () => {
    const { doc, removedLinks, removedMedia } = filterAddresses({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "a",
              marks: [{ type: "hyperlink", attrs: { href: "mailto:x@y.z" } }],
            },
            {
              type: "text",
              text: "b",
              marks: [
                { type: "hyperlink", attrs: { href: "file:///etc/passwd" } },
                { type: "bold" },
              ],
            },
          ],
        },
        { type: "youtube", attrs: { src: "http://www.youtube.com/watch?v=x" } },
        { type: "image", attrs: { src: "https://example.com/a.png" } },
      ],
    });
    expect(removedLinks).toBe(1);
    expect(removedMedia).toBe(1);
    expect(doc.content?.map((node) => node.type)).toEqual([
      "paragraph",
      "image",
    ]);
    expect(doc.content?.[0]?.content?.[1]?.marks).toEqual([{ type: "bold" }]);
  });

  it("keeps an image's sha256 asset ref (a backup's images) and nothing like it", () => {
    const hex = "a".repeat(64);
    const { doc, removedMedia } = filterAddresses({
      type: "doc",
      content: [
        { type: "image", attrs: { src: `asset:sha256-${hex}` } },
        { type: "image", attrs: { src: `asset:sha256-${hex.slice(1)}` } },
        { type: "image", attrs: { src: `asset:blake3-${hex}` } },
        { type: "youtube", attrs: { src: `asset:sha256-${hex}` } },
      ],
    });
    expect(removedMedia).toBe(3);
    expect(doc.content).toEqual([
      { type: "image", attrs: { src: `asset:sha256-${hex}` } },
    ]);
  });
});
