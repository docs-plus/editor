/**
 * Word `.docx` import (IM3; onboarding §4.4, §5.4): the fixture's
 * headings, table, image, footnote and comment; the hostile zip reader
 * runs before mammoth; `externalFileAccess` stays off; the HTML goes to
 * the renderer whole, never parsed in the worker.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { deflateSync, strToU8, zipSync } from "fflate";
import * as Y from "yjs";

import { readZipEntries, ZipError } from "@/lib/archive/zip";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import {
  DOCX_ZIP_LIMITS,
  docxDraft,
  MAX_DOCX_HTML_CHARS,
  rewriteNotes,
} from "@/lib/import/docx";
import { finishDraft } from "@/lib/import/finish";
import { emptyReport, reportLines, skipMessage } from "@/lib/import/report";

import { docxFixture, PNG_1PX } from "../../../helpers/docx-fixture";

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
    // Images travel as bytes beside the HTML, never as data URLs in it.
    expect(html).not.toContain("data:");
    expect(html).toContain(`<img src="${draft.imagePrefix}0"`);
    expect(draft.imagePrefix).toMatch(/^tinydocy-word-image-[0-9a-f]{32}\/$/);
    expect(draft.images?.map((image) => image.byteLength)).toEqual([
      PNG_1PX.byteLength,
    ]);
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
    expect(result.draft.images).toEqual([]);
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
  const prefix = result.draft.imagePrefix as string;
  const piped: number[] = [];
  const looked: string[] = [];
  const finished = await finishDraft(result.draft, {
    // Stands in for the sanitiser (DOMPurify needs a real browser).
    htmlToBlocks: (html): JSONContent[] => [
      {
        type: "paragraph",
        content: [{ type: "text", text: `${html.length}` }],
      },
      { type: "image", attrs: { src: `${prefix}0` } },
      // Another draft's (or a guessed) name is not this draft's image.
      { type: "image", attrs: { src: "tinydocy-word-image-x/0" } },
    ],
    prepareImageBytes: async (bytes) => {
      piped.push(bytes.byteLength);
      return { ok: true, src: "data:image/webp;base64,BBBB" };
    },
    resolveImage: async (src) => {
      looked.push(src);
      return { ok: false, reason: "missing" };
    },
  });
  expect(piped).toEqual([PNG_1PX.byteLength]);
  expect(looked).toEqual(["tinydocy-word-image-x/0"]);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, finished.state);
  const json = yDocToJSON(doc);
  doc.destroy();
  expect(finished.title).toBe("Quarterly report");
  expect(json.content?.[0].content?.[0].text).toBe("Quarterly report");
  expect(json.content?.[2].attrs?.src).toBe("data:image/webp;base64,BBBB");
  expect(finished.imagesMissing).toBe(1);
});

test("HTML over the cap is too large, before it reaches the renderer", async () => {
  // Small text, compressible: about 2.6 M characters of HTML.
  const body = Array.from(
    { length: 60_000 },
    (_, i) =>
      `<w:p><w:r><w:t>Paragraph number ${i} of the long one</w:t></w:r></w:p>`,
  ).join("");
  const big = docxFixture({ body });
  expect(await docxDraft("Big.docx", big)).toEqual({
    ok: false,
    failure: "too_large",
  });
  expect(MAX_DOCX_HTML_CHARS).toBe(2 * 1024 * 1024);
});

describe("JSZip never reads more than the pre-check approved", () => {
  const le = (n: number, b: number) => {
    const a = new Uint8Array(b);
    for (let i = 0; i < b; i++) a[i] = (n >>> (8 * i)) & 0xff;
    return a;
  };
  const cat = (...p: Uint8Array[]) => {
    const out = new Uint8Array(p.reduce((s, x) => s + x.length, 0));
    let at = 0;
    for (const x of p) {
      out.set(x, at);
      at += x.length;
    }
    return out;
  };

  /**
   * The review's probe (eocd-diff): a valid .docx whose end record's
   * comment hides a second central directory and end record pointing at
   * a bomb hidden inside a stored entry. Our reader took the real end
   * record; JSZip took the hidden one.
   */
  function hiddenDirectory(): Uint8Array {
    const BOMB = 32 * 1024 * 1024;
    const bomb = deflateSync(new Uint8Array(BOMB), { level: 9 });
    const name = strToU8("word/document.xml");
    const hidden = cat(
      le(0x04034b50, 4),
      le(20, 2),
      le(0, 2),
      le(8, 2),
      le(0, 4),
      le(0, 4),
      le(bomb.length, 4),
      le(BOMB, 4),
      le(name.length, 2),
      le(0, 2),
      name,
      bomb,
    );
    const zip = zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      "word/document.xml": strToU8("<w:document/>"),
      "word/media/blob.bin": [hidden, { level: 0 }],
    });
    const blob = strToU8("word/media/blob.bin");
    let local = -1;
    for (let i = 0; i < zip.length - 4; i++)
      if (
        zip[i] === 0x50 &&
        zip[i + 1] === 0x4b &&
        zip[i + 2] === 3 &&
        zip[i + 3] === 4
      ) {
        const nl = zip[i + 26] | (zip[i + 27] << 8);
        const el = zip[i + 28] | (zip[i + 29] << 8);
        if (nl === blob.length && blob.every((b, k) => zip[i + 30 + k] === b)) {
          local = i + 30 + nl + el;
          break;
        }
      }
    const end = zip.length - 22;
    const cd = cat(
      le(0x02014b50, 4),
      le(20, 2),
      le(20, 2),
      le(0, 2),
      le(8, 2),
      le(0, 4),
      le(0, 4),
      le(bomb.length, 4),
      le(BOMB, 4),
      le(name.length, 2),
      le(0, 2),
      le(0, 2),
      le(0, 2),
      le(0, 2),
      le(0, 4),
      le(local, 4),
      name,
    );
    const fake = cat(
      le(0x06054b50, 4),
      le(0, 2),
      le(0, 2),
      le(1, 2),
      le(1, 2),
      le(cd.length, 4),
      le(end + 22, 4),
      le(0, 2),
    );
    const comment = cat(cd, fake, new Uint8Array([0]));
    return cat(zip.subarray(0, end + 20), le(comment.length, 2), comment);
  }

  test("an end record hidden in the comment is refused by the pre-check", async () => {
    const crafted = hiddenDirectory();
    const read = async () => {
      for await (const _ of readZipEntries(crafted, DOCX_ZIP_LIMITS));
    };
    await expect(read()).rejects.toMatchObject({ code: "corrupt" });
    expect(await docxDraft("evil.docx", crafted)).toEqual({
      ok: false,
      failure: "corrupt",
    });
  });

  test("a central directory with bytes past its entries is refused", async () => {
    const zip = zipSync({ "a.xml": strToU8("x") });
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    // Claim one byte more of directory, moved one byte earlier.
    view.setUint32(end + 12, view.getUint32(end + 12, true) + 1, true);
    view.setUint32(end + 16, view.getUint32(end + 16, true) - 1, true);
    const read = async () => {
      for await (const _ of readZipEntries(zip, DOCX_ZIP_LIMITS));
    };
    await expect(read()).rejects.toBeInstanceOf(ZipError);
  });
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
