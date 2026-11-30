import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import {
  checkDerivedRows,
  type DerivedRows as EngineRows,
  MAX_DERIVED_ROWS,
  MAX_DERIVED_TEXT,
} from "@/desktop/storage/engine/derive";
import {
  DERIVE_VERSION,
  deriveContent,
  deriveYDoc,
  docFromContent,
  SchemaMismatchError,
} from "@/lib/headless/derive";
import {
  documentTitle,
  SNIPPET_MAX,
  TITLE_MAX,
} from "@/lib/headless/document-text";
import {
  DOCUMENT_FRAGMENT,
  jsonToYDoc,
  yDocToProseMirror,
} from "@/lib/headless/headless-schema";
import { DERIVE_VERSION as LINKS_DERIVE_VERSION } from "@/lib/links/derive-version";
import { TEXT_MAX } from "@/lib/links/extract-links";

import { ALL_NODES_DOC } from "../../../fixtures/all-nodes-document";

/**
 * LK4a's headless derive (offline data-model revision §4.3): a stored
 * document's links, headings, title and snippet, with no editor, in the
 * shape `derive.put` accepts.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

const text = (value: string, href?: string): JSONContent =>
  href
    ? {
        type: "text",
        text: value,
        marks: [{ type: "hyperlink", attrs: { href } }],
      }
    : { type: "text", text: value };
const heading = (
  tocId: string | null,
  level: number,
  ...content: JSONContent[]
): JSONContent => ({
  type: "heading",
  attrs: tocId ? { level, "data-toc-id": tocId } : { level },
  content,
});
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const docOf = (...content: JSONContent[]) =>
  jsonToYDoc({ type: "doc", content });

/** The rows pass the storage worker's shape check unchanged. */
function expectStorable(rows: EngineRows) {
  expect(checkDerivedRows(rows)).toEqual(rows);
}

describe("deriveYDoc", () => {
  it("derives links, headings, title and snippet in one call", () => {
    const ydoc = docOf(
      heading(T1, 1, text("Quarterly "), text("plan")),
      paragraph(
        text("Read "),
        text("the budget", `tinydocy:doc/${KEY}`),
        text(" first."),
      ),
      heading(T2, 2, text("Risks")),
      paragraph(text("None yet.")),
    );
    const rows = deriveYDoc(ydoc);
    expect(rows).toEqual({
      links: [
        {
          ord: 0,
          src_toc_id: T1,
          target_key: KEY,
          target_toc_id: "",
          text: "the budget",
          context: "Read the budget first.",
        },
      ],
      headings: [
        { ord: 0, toc_id: T1, level: 1, text: "Quarterly plan" },
        { ord: 1, toc_id: T2, level: 2, text: "Risks" },
      ],
      title: "Quarterly plan",
      snippet: "Read the budget first. Risks None yet.",
    });
    expectStorable(rows);
  });

  it("reads an empty fragment as an untitled, empty document", () => {
    expect(deriveYDoc(new Y.Doc())).toEqual({
      links: [],
      headings: [],
      title: "",
      snippet: "",
    });
  });

  it("never writes to the Y.Doc", () => {
    const ydoc = docOf(heading(T1, 1, text("Title")), paragraph(text("Body")));
    const before = Y.encodeStateAsUpdate(ydoc);
    let writes = 0;
    ydoc.on("update", () => {
      writes += 1;
    });
    deriveYDoc(ydoc);
    expect(writes).toBe(0);
    expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before);
  });

  it("gives the title Markdown export gives, hard breaks as spaces", () => {
    const ydoc = jsonToYDoc(ALL_NODES_DOC);
    const rows = deriveYDoc(ydoc);
    expect(rows.title).toBe("Kitchen sink");
    expect(rows.headings.length).toBeGreaterThan(0);
    expectStorable(rows);
    expect(rows.title).toBe(documentTitle(yDocToProseMirror(ydoc)));
  });

  it("refuses a document that doesn't fit the schema, rather than guess", () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(DOCUMENT_FRAGMENT);
    fragment.insert(0, [new Y.XmlElement("hologram")]);
    expect(() => deriveYDoc(ydoc)).toThrow(SchemaMismatchError);
  });

  it("cuts the snippet at SNIPPET_MAX, never inside a surrogate pair", () => {
    const ydoc = docOf(
      heading(T1, 1, text("T")),
      paragraph(text(`a${"😀".repeat(200)}`)),
      ...Array.from({ length: 50 }, () => paragraph(text("more"))),
    );
    const { snippet } = deriveYDoc(ydoc);
    expect(snippet.length).toBe(SNIPPET_MAX - 1);
    expect(snippet).toBe(`a${"😀".repeat((SNIPPET_MAX - 2) / 2)}`);
  });

  it("keeps a long title to TITLE_MAX", () => {
    const { title } = deriveYDoc(docOf(heading(T1, 1, text("x".repeat(500)))));
    expect(title).toBe("x".repeat(TITLE_MAX));
  });
});

describe("the stored shape (derive.put's caps)", () => {
  it("caps link and heading text at the stored 160", () => {
    expect(TEXT_MAX).toBe(MAX_DERIVED_TEXT);
    const long = "word ".repeat(100);
    const rows = deriveYDoc(
      docOf(
        heading(T1, 1, text(long)),
        paragraph(text(long, `tinydocy:doc/${KEY}`)),
      ),
    );
    expect(rows.headings[0]?.text.length).toBeLessThanOrEqual(MAX_DERIVED_TEXT);
    expect(rows.links[0]?.text.length).toBeLessThanOrEqual(MAX_DERIVED_TEXT);
    expectStorable(rows);
  });

  it("treats an over-long data-toc-id as no id, so the document still stores", () => {
    const rows = deriveYDoc(
      docOf(
        heading("x".repeat(400), 1, text("Title")),
        paragraph(text("to", `tinydocy:doc/${KEY}`)),
      ),
    );
    expect(rows.headings).toEqual([]);
    expect(rows.links[0]?.src_toc_id).toBe("");
    expectStorable(rows);
  });

  it("treats a data-toc-id holding a control or bidi character as no id", () => {
    // Stripped by derive.put, "\u0001\u202e" would become "" and refuse the
    // document; "a\u0001b" would be stored as "ab" and jump nowhere.
    for (const tocId of ["\u0001\u202e", "a\u0001b", "a\u2066b", "a\u0085b"]) {
      const rows = deriveYDoc(
        docOf(
          heading(tocId, 1, text("Title")),
          paragraph(text("to", `tinydocy:doc/${KEY}`)),
        ),
      );
      expect(rows.headings).toEqual([]);
      expect(rows.links[0]?.src_toc_id).toBe("");
      expectStorable(rows);
    }
  });

  it(`keeps at most ${MAX_DERIVED_ROWS} heading rows`, () => {
    const ydoc = docOf(
      ...Array.from({ length: MAX_DERIVED_ROWS + 10 }, (_, i) =>
        heading(`id-${i}`, 2, text(`H${i}`)),
      ),
    );
    const rows = deriveYDoc(ydoc);
    expect(rows.headings.length).toBe(MAX_DERIVED_ROWS);
    expectStorable(rows);
  });
});

describe("deriveContent", () => {
  it("derives a snapshot plus newer rows as their merged state", () => {
    const ydoc = docOf(heading(T1, 1, text("Title")));
    const snapshot = Y.encodeStateAsUpdate(ydoc);
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => updates.push(update));
    const title = ydoc.getXmlFragment(DOCUMENT_FRAGMENT).get(0) as Y.XmlElement;
    (title.get(0) as Y.XmlText).insert(5, " two");
    const fromRows = deriveContent({ snapshot, updates });
    expect(fromRows).toEqual(deriveYDoc(ydoc));
    expect(fromRows.title).toBe("Title two");
    expect(
      deriveContent({ snapshot: null, updates: [snapshot, ...updates] }),
    ).toEqual(fromRows);
    expect(
      docFromContent({ snapshot: null, updates: [] }).getXmlFragment(
        DOCUMENT_FRAGMENT,
      ).length,
    ).toBe(0);
  });

  it("has one version for everything derived", () => {
    expect(DERIVE_VERSION).toBe(LINKS_DERIVE_VERSION);
  });
});
