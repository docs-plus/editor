/**
 * Word `.docx` import (IM3; onboarding §4.4, §5.4): the fixture's
 * headings, table, image, footnote and comment; the hostile zip reader
 * runs before mammoth; `externalFileAccess` stays off; the HTML goes to
 * the renderer whole, never parsed in the worker.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { zipSync } from "fflate";
import * as Y from "yjs";

import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { DOCX_ZIP_LIMITS, docxDraft, rewriteNotes } from "@/lib/import/docx";
import { finishDraft } from "@/lib/import/finish";
import { emptyReport, reportLines, skipMessage } from "@/lib/import/report";

import { docxFixture } from "../../../helpers/docx-fixture";

describe("docxDraft", () => {
  test("the title, the HTML for the renderer, footnotes and comments", async () => {
    const result = await docxDraft("Report.docx", docxFixture());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { draft } = result;
    expect(draft.kind).toBe("docx");
    expect(draft.title).toBe("Quarterly report");
    expect(draft.html).toHaveLength(1);
    const html = draft.html[0];
    expect(html).toStartWith("<h1>Goals</h1>");
    expect(html).toContain("<strong>Bold</strong> and a note<sup>1</sup>");
    expect(html).toContain("<table>");
    expect(html).toContain('<img src="data:image/png;base64,');
    expect(html).toContain('<h2>Notes</h2><ol><li id="footnote-1">');
    expect(html).not.toContain("↑");
    expect(html).not.toContain("A comment");
    expect(draft.notes.wordComments).toBe(1);
    expect(draft.notes.footnotes).toBe(1);
  });

  test("no comments file: nothing counted", async () => {
    const result = await docxDraft("a.docx", docxFixture({ comments: false }));
    expect(result.ok && result.draft.notes.wordComments).toBe(0);
  });

  test("a javascript: hyperlink reaches only the renderer's sanitiser", async () => {
    const result = await docxDraft(
      "a.docx",
      docxFixture({ link: "javascript:alert(1)" }),
    );
    // mammoth "performs no sanitisation"; the worker never parses HTML,
    // so the link is in the fragment the renderer sanitises
    // (import-sanitizer.spec.ts covers that step in Chromium).
    expect(result.ok && result.draft.html[0]).toContain("javascript:");
  });

  test("externalFileAccess stays off: a linked file is never read", async () => {
    const doc = docxFixture({
      extra: {
        "word/_rels/document.xml.rels": new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file:///etc/hosts" TargetMode="External"/><Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>',
        ),
      },
    });
    const result = await docxDraft("a.docx", doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.html[0]).not.toContain("localhost");
    expect(result.draft.html[0]).not.toContain("data:image");
  });

  test("the zip reader refuses a bomb before mammoth sees it", async () => {
    const bomb = zipSync({
      "word/document.xml": new Uint8Array(4 * 1024 * 1024),
    });
    expect(bomb.byteLength).toBeLessThan(
      (4 * 1024 * 1024) / DOCX_ZIP_LIMITS.maxRatio,
    );
    expect(await docxDraft("bomb.docx", bomb)).toEqual({
      ok: false,
      failure: "too_large",
    });
  });

  test("not a zip, or no document part: damaged", async () => {
    expect(await docxDraft("a.docx", new TextEncoder().encode("PK"))).toEqual({
      ok: false,
      failure: "corrupt",
    });
    expect(
      await docxDraft("a.docx", zipSync({ "x.xml": new Uint8Array(1) })),
    ).toEqual({ ok: false, failure: "corrupt" });
  });

  test("over 50 MiB is refused before it is read", async () => {
    expect(
      await convertDocumentAsync(
        "a.docx",
        new Uint8Array(50 * 1024 * 1024 + 1),
      ),
    ).toEqual({ ok: false, failure: "too_large" });
  });
});

test("rewriteNotes: endnotes too, one Notes heading", () => {
  expect(
    rewriteNotes(
      '<p>a<sup><a href="#endnote-2" id="endnote-ref-2">[2]</a></sup></p><ol><li id="endnote-2"><p>n <a href="#endnote-ref-2">↑</a></p></li></ol>',
    ),
  ).toBe(
    '<p>a<sup>2</sup></p><h2>Notes</h2><ol><li id="endnote-2"><p>n</p></li></ol>',
  );
});

test("finished: the fragment is spliced after the title; Word images go through the pipeline", async () => {
  const result = await docxDraft("Report.docx", docxFixture());
  if (!result.ok) throw new Error(result.failure);
  const seen: string[] = [];
  const finished = await finishDraft(result.draft, {
    // Stands in for the sanitiser (DOMPurify needs a real browser).
    htmlToBlocks: (html): JSONContent[] => [
      {
        type: "paragraph",
        content: [{ type: "text", text: `${html.length}` }],
      },
      { type: "image", attrs: { src: "data:image/png;base64,AAAA" } },
    ],
    resolveImage: async (src) => {
      seen.push(src);
      return { ok: true, src: "data:image/webp;base64,BBBB" };
    },
  });
  expect(seen).toEqual(["data:image/png;base64,AAAA"]);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, finished.state);
  const json = yDocToJSON(doc);
  doc.destroy();
  expect(finished.title).toBe("Quarterly report");
  expect(json.content?.[0].content?.[0].text).toBe("Quarterly report");
  expect(json.content?.[2].attrs?.src).toBe("data:image/webp;base64,BBBB");
});

test("a damaged Word file says so", () => {
  expect(
    skipMessage({ path: "a.docx", kind: "docx", reason: "corrupt", size: 2 }),
  ).toBe("damaged, or not a Word document.");
});

test("the report counts Word comments", () => {
  const report = { ...emptyReport(null, 1), wordComments: 3 };
  report.imported.push({ id: "d", path: "a.docx", title: "A" });
  expect(reportLines(report).changed).toEqual([
    "3 Word comments weren't imported.",
  ]);
});
