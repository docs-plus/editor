/**
 * Conversion goldens (IM1; onboarding §5.4): small hand-made sources
 * through the worker step (`convertDocument`) and the renderer step
 * (`finishDraft`), asserting the stored ProseMirror JSON and the counts.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertDocument } from "@/lib/import/convert-document";
import { finishDraft } from "@/lib/import/finish";
import { encodeTinydoc } from "@/lib/tinydoc/format";

const enc = (text: string) => new TextEncoder().encode(text);

/** The stored JSON, without attrs the schema fills in. */
function strip(node: JSONContent): JSONContent {
  const out: JSONContent = { type: node.type };
  if (node.text !== undefined) out.text = node.text;
  if (node.marks) out.marks = node.marks.map((m) => ({ type: m.type }));
  if (node.type === "heading") out.attrs = { level: node.attrs?.level };
  if (node.type === "image") out.attrs = { src: node.attrs?.src };
  if (node.type === "taskItem") out.attrs = { checked: node.attrs?.checked };
  if (node.content) out.content = node.content.map(strip);
  return out;
}

/**
 * The renderer's sanitiser stands in as a marker: DOMPurify can't run under
 * happy-dom, so the sanitiser corpus runs in Chromium
 * (`tests/e2e/import-sanitizer.spec.ts`). This checks the splice.
 */
const fragment = (html: string): JSONContent[] => [
  {
    type: "paragraph",
    content: [{ type: "text", text: `HTML ${html.trim()}` }],
  },
];

async function convert(name: string, text: string | Uint8Array) {
  const result = convertDocument(
    name,
    typeof text === "string" ? enc(text) : text,
  );
  if (!result.ok) throw new Error(result.failure);
  const finished = await finishDraft(result.draft, {
    htmlToBlocks: fragment,
    resolveImage: async (src) =>
      src.includes("found")
        ? { ok: true, src: "data:image/png;base64,iVBORw0KGgo=" }
        : { ok: false, reason: "missing" },
  });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, finished.state);
  const json = strip(yDocToJSON(doc));
  doc.destroy();
  return { draft: result.draft, finished, json };
}

const text = (value: string, ...marks: string[]): JSONContent =>
  marks.length
    ? { type: "text", text: value, marks: marks.map((type) => ({ type })) }
    : { type: "text", text: value };
const p = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const h = (level: number, value: string): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});

describe("Obsidian note", () => {
  const note = `---
title: Trip
tags: [travel]
aliases: [Holiday]
cssclass: wide
---
# Trip

Plan with [[Project|the project]]. ==Very **bold**== idea[^1].

> [!tip] Pack light
> One bag.

![[found.png]]
![missing](att/missing.png)

- [x] Book
- [ ] Pack

[^1]: From the guide.
`;

  test("the JSON: title once, marks, callout, images, tasks, Notes", async () => {
    const { json, finished, draft } = await convert("Trip.md", note);
    expect(finished.title).toBe("Trip");
    expect(json.content).toEqual([
      h(1, "Trip"),
      p(
        text("Plan with [[Project|the project]]. "),
        text("Very ", "highlight"),
        text("bold", "bold", "highlight"),
        text(" idea"),
        text("1", "superscript"),
        text("."),
      ),
      {
        type: "blockquote",
        content: [p(text("Tip: Pack light", "bold")), p(text("One bag."))],
      },
      { type: "image", attrs: { src: "data:image/png;base64,iVBORw0KGgo=" } },
      p(text("Image not found: missing.png", "italic")),
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [p(text("Book"))],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [p(text("Pack"))],
          },
        ],
      },
      h(2, "Notes"),
      {
        type: "orderedList",
        content: [{ type: "listItem", content: [p(text("From the guide."))] }],
      },
    ]);
    expect(draft.tags).toEqual(["travel"]);
    expect(draft.notes).toMatchObject({
      noteLinks: 1,
      noteLinkExample: "[[Project|the project]]",
      footnotes: 1,
      callouts: 1,
      droppedProperties: 2,
    });
    expect(finished.imagesMissing).toBe(1);
  });
});

describe("raw HTML inside Markdown", () => {
  test("each block with HTML goes to the renderer whole, and comes back in its place", async () => {
    const { json, draft } = await convert(
      "x.md",
      '# X\n\nbefore\n\n<div onclick="steal()">raw <b>bold</b></div>\n\nmid <u>under</u> <img src=x onerror=alert(1)>\n\nafter\n',
    );
    expect(draft.html).toEqual([
      '<div onclick="steal()">raw <b>bold</b></div>\n\n',
      "<p>mid <u>under</u> <img src=x onerror=alert(1)></p>\n",
    ]);
    expect(json.content).toEqual([
      h(1, "X"),
      p(text("before")),
      p(text('HTML <div onclick="steal()">raw <b>bold</b></div>')),
      p(text("HTML <p>mid <u>under</u> <img src=x onerror=alert(1)></p>")),
      p(text("after")),
    ]);
  });

  test("without a sanitiser the HTML is left out, never kept raw", async () => {
    const result = convertDocument(
      "x.md",
      enc("# X\n\n<script>alert(1)</script>\n"),
    );
    if (!result.ok) throw new Error(result.failure);
    const finished = await finishDraft(result.draft, {});
    const doc = new Y.Doc();
    Y.applyUpdate(doc, finished.state);
    expect(JSON.stringify(yDocToJSON(doc))).not.toContain("alert");
    doc.destroy();
  });
});

describe("the splice on the window's thread", () => {
  const draftWith = (fragments: string[]) => {
    const source = fragments.map((_, i) => `<b>f${i}</b>`).join("\n\n");
    const result = convertDocument("a.md", enc(`# T\n\n${source}\n`));
    if (!result.ok) throw new Error(result.failure);
    return { ...result.draft, html: fragments };
  };

  test("yields to the window between fragments once 8 ms have passed", async () => {
    const log: string[] = [];
    const draft = draftWith(["a", "b", "c", "d"]);
    setTimeout(() => log.push("timer"), 0);
    await finishDraft(draft, {
      htmlToBlocks: (html) => {
        log.push(html);
        const until = performance.now() + 10;
        while (performance.now() < until) {
          // One slow fragment's parse.
        }
        return fragment(html);
      },
    });
    // The timer runs between fragments, not after the last one.
    expect(log[0]).not.toBe("timer");
    expect(log.at(-1)).not.toBe("timer");
    expect(log).toContain("timer");
  });

  test("a fragment over its caps stops the document as too large", async () => {
    const draft = draftWith(["<p>ok</p>", "<b>x</b>".repeat(16_001)]);
    let parsed = 0;
    await expect(
      finishDraft(draft, {
        htmlToBlocks: (html) => {
          parsed += 1;
          return fragment(html);
        },
      }),
    ).rejects.toMatchObject({ code: "import_too_large" });
    expect(parsed).toBe(1);
  });
});

describe("other kinds", () => {
  test("plain text: the file name is the title", async () => {
    const { json } = await convert("Shopping.txt", "milk\neggs\n\nbread");
    expect(json.content?.[0]).toEqual(h(1, "Shopping"));
    expect(json.content).toHaveLength(3);
  });

  test("a Google Docs Markdown download keeps headings, lists and links", async () => {
    const { json } = await convert(
      "Doc.md",
      "# Plan\n\n## Goals\n\n* **Ship** it\n* [Spec](https://example.com/spec)\n",
    );
    expect(json.content?.[1]).toEqual(h(2, "Goals"));
    expect(JSON.stringify(json)).toContain('"hyperlink"');
  });

  test(".tinydoc: decoded, guarded and kept with its lineage", async () => {
    const source = await convert("a.md", "# Kept\n\nBody");
    const lineage = "2b8f4a3c-1d2e-4f50-8a6b-7c8d9e0f1a2b";
    const file = encodeTinydoc({
      state: source.finished.state,
      lineage,
      schema: source.finished.schema,
      savedAt: Date.UTC(2026, 10, 1),
    });
    const { json, draft } = await convert("a.tinydoc", file);
    expect(draft.lineage).toBe(lineage);
    expect(json.content?.[0]).toEqual(h(1, "Kept"));
  });

  test("damaged and oversized files fail without throwing", () => {
    expect(convertDocument("x.md", new Uint8Array([0xff, 0xfe, 0x00]))).toEqual(
      {
        ok: false,
        failure: "corrupt",
      },
    );
    expect(convertDocument("x.md", new Uint8Array(1024 * 1024 + 1))).toEqual({
      ok: false,
      failure: "too_large",
    });
    expect(convertDocument("x.pdf", enc("%PDF"))).toEqual({
      ok: false,
      failure: "unsupported",
    });
  });
});
