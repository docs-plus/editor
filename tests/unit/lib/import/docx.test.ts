/**
 * Word `.docx` import (IM3; onboarding §4.4, §5.4): the fixture's
 * headings, table, image, footnote and comment; the hostile zip reader
 * runs before mammoth; `externalFileAccess` stays off; the HTML goes to
 * the renderer whole, never parsed in the worker.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { deflateSync, strToU8, unzipSync, zipSync } from "fflate";
import * as Y from "yjs";

import { readZipEntries } from "@/lib/archive/zip";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import {
  DOCX_ZIP_LIMITS,
  docxDraft,
  MAX_DOCX_HTML_CHARS,
  MAX_DOCX_IMAGE_BYTES,
  MAX_DOCX_IMAGE_READ_BYTES,
  rewriteNotes,
} from "@/lib/import/docx";
import { finishDraft, OVER_BUDGET } from "@/lib/import/finish";
import { fragmentTooLarge, htmlPlaceholder } from "@/lib/import/html-handoff";
import { MAX_HTML_FRAGMENT_ITEMS } from "@/lib/import/manifest";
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

  test("a long document's HTML is split between top-level elements, each fragment within the one-task caps", async () => {
    // 12,000 paragraphs of bold, italic and plain runs: past one
    // fragment's tag cap, well within the total.
    const run = (text: string, props = "") =>
      `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
    const body = Array.from(
      { length: 12_000 },
      (_, i) =>
        `<w:p>${run(`p${i} `)}${run("bold ", "<w:b/>")}${run("italic", "<w:i/>")}</w:p>`,
    ).join("");
    const result = await docxDraft("Long.docx", docxFixture({ body }));
    if (!result.ok) throw new Error(result.failure);
    const { draft } = result;
    expect(draft.html.length).toBeGreaterThan(1);
    for (const fragment of draft.html)
      expect(fragmentTooLarge(fragment)).toBe(false);
    // In order, nothing lost, one placeholder per fragment after the title.
    const joined = draft.html.join("");
    expect(joined).toStartWith("<h1>Goals</h1>");
    expect(joined.indexOf("<p>p0 ")).toBeLessThan(joined.indexOf("<p>p11999 "));
    expect(joined.match(/<p>p\d+ /g)).toHaveLength(12_000);
    expect(
      draft.json.content?.slice(1).map((n) => n.content?.[0].text),
    ).toEqual(draft.html.map((_, i) => htmlPlaceholder(i)));
  });

  test("a table too large for one task imports sliced by rows; one row too large makes the file too large", async () => {
    const cell = (text: string) =>
      `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const table = (rows: number) =>
      `<w:tbl>${Array.from({ length: rows }, (_, i) => `<w:tr>${cell(`a${i}`)}${cell("b")}</w:tr>`).join("")}</w:tbl>`;
    // Each row is tr, two td and two p: 5 tags, so a table of
    // MAX_HTML_FRAGMENT_ITEMS / 5 rows is one fragment's worth.
    const rows = Math.floor(MAX_HTML_FRAGMENT_ITEMS / 5);
    const whole = await docxDraft(
      "t.docx",
      docxFixture({ body: table(rows - 10) }),
    );
    expect(whole.ok && whole.draft.notes.splitTables).toBe(0);
    const sliced = await docxDraft(
      "t.docx",
      docxFixture({ body: table(rows + 10) }),
    );
    if (!sliced.ok) throw new Error(sliced.failure);
    expect(sliced.draft.notes.splitTables).toBe(1);
    for (const fragment of sliced.draft.html)
      expect(fragmentTooLarge(fragment)).toBe(false);
    // One row of 1,800 cells is past the caps alone.
    const wide = `<w:tbl><w:tr>${cell("x").repeat(1800)}</w:tr></w:tbl>`;
    expect(await docxDraft("t.docx", docxFixture({ body: wide }))).toEqual({
      ok: false,
      failure: "too_large",
    });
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
    // Two files, but the end record counts one: the second central record
    // is left over, which JSZip would still read.
    const zip = zipSync({ "a.xml": strToU8("x"), "b.xml": strToU8("y") });
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    view.setUint16(end + 8, 1, true);
    view.setUint16(end + 10, 1, true);
    const read = async () => {
      for await (const _ of readZipEntries(zip, DOCX_ZIP_LIMITS));
    };
    await expect(read()).rejects.toThrow("central directory has extra bytes");
  });

  test("a Unicode Path extra field can't rename an entry for mammoth", async () => {
    // `word/zz.xml` says, in a 0x7075 extra field, that its name is
    // `word/document.xml`. Our reader ignores the field; JSZip honours it,
    // so reading the original bytes would show the hidden document.
    const name = strToU8("word/zz.xml");
    const unicode = strToU8("word/document.xml");
    const field = new Uint8Array(5 + unicode.length);
    field[0] = 1;
    new DataView(field.buffer).setUint32(1, crc32(name), true);
    field.set(unicode, 5);
    const hidden = strToU8(
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>HIDDEN DOC</w:t></w:r></w:p></w:body></w:document>',
    );
    const base = unzipSync(docxFixture());
    const crafted = zipSync({
      ...base,
      "word/zz.xml": [hidden, { extra: { 28789: field } }],
    });
    // The control: JSZip on the original bytes reads the hidden one.
    const JSZip = (await import("jszip")).default;
    const original = await JSZip.loadAsync(crafted);
    expect(await original.file("word/document.xml")?.async("string")).toContain(
      "HIDDEN DOC",
    );
    const result = await docxDraft("Report.docx", crafted);
    expect(result.ok && result.draft.title).toBe("Quarterly report");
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

test("the report says long tables were split", () => {
  const one = { ...emptyReport(null, 1), splitTables: 1 };
  one.imported.push({ id: "d", path: "a.docx", title: "A" });
  expect(reportLines(one).changed).toEqual([
    "1 long table was split into smaller tables.",
  ]);
  const two = { ...one, splitTables: 2 };
  expect(reportLines(two).changed).toEqual([
    "2 long tables were split into smaller tables.",
  ]);
});

/** CRC-32 (IEEE), for the Unicode Path field's check of the stored name. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1)
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe("Word images are read within the budget (review of #363)", () => {
  const drawing = (rId: string) =>
    `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="pic"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const MiB = 1024 * 1024;
  /** Random bytes (incompressible, so no zip-bomb ratio trips). */
  const noise = (size: number) => {
    const data = new Uint8Array(size);
    for (let at = 0; at < size; at += 65_536)
      crypto.getRandomValues(data.subarray(at, Math.min(size, at + 65_536)));
    return data;
  };

  /** The fixture plus `count` distinct stored images, each referenced once. */
  function distinct(count: number, size: number): Uint8Array {
    const files = unzipSync(
      docxFixture({
        body: Array.from({ length: count }, (_, i) => drawing(`rIdX${i}`)).join(
          "",
        ),
      }),
    );
    const rels = Array.from(
      { length: count },
      (_, i) =>
        `<Relationship Id="rIdX${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/x${i}.png"/>`,
    ).join("");
    const relsPath = "word/_rels/document.xml.rels";
    files[relsPath] = strToU8(
      new TextDecoder()
        .decode(files[relsPath])
        .replace("</Relationships>", `${rels}</Relationships>`),
    );
    for (let i = 0; i < count; i += 1)
      files[`word/media/x${i}.png`] = noise(size);
    return zipSync(files, { level: 0 });
  }

  test("a logo referenced 400 times is posted once and every reference resolves", async () => {
    const logo = new Uint8Array(64 * 1024);
    logo.set(PNG_1PX);
    const result = await docxDraft(
      "Many.docx",
      docxFixture({
        body: Array.from({ length: 400 }, () => drawing("rIdImg")).join(""),
        extra: { "word/media/pic.png": logo },
      }),
    );
    if (!result.ok) throw new Error(result.failure);
    // The fixture's own image and the 400 references are the same bytes.
    expect(result.draft.images?.map((image) => image.byteLength)).toEqual([
      64 * 1024,
    ]);
    const html = result.draft.html.join("");
    const prefix = result.draft.imagePrefix as string;
    expect(html.match(/<img /g)).toHaveLength(401);
    expect(html.split(`${prefix}0"`).length - 1).toBe(401);
    expect(html).not.toContain(`${prefix}${OVER_BUDGET}`);
  });

  test("reading stops at four times the budget, repeats included", async () => {
    // A 1 MiB image referenced 400 times: 401 MiB to read. It is kept
    // once, and references past 128 MiB read resolve as over the budget.
    const big = new Uint8Array(MiB);
    big.set(PNG_1PX);
    const result = await docxDraft(
      "Huge.docx",
      docxFixture({
        body: Array.from({ length: 400 }, () => drawing("rIdImg")).join(""),
        extra: { "word/media/pic.png": big },
      }),
    );
    if (!result.ok) throw new Error(result.failure);
    expect(result.draft.images?.map((image) => image.byteLength)).toEqual([
      MiB,
    ]);
    const html = result.draft.html.join("");
    const prefix = result.draft.imagePrefix as string;
    expect(html.split(`${prefix}0"`).length - 1).toBe(
      MAX_DOCX_IMAGE_READ_BYTES / MiB,
    );
    expect(html.split(`${prefix}${OVER_BUDGET}"`).length - 1).toBe(
      401 - MAX_DOCX_IMAGE_READ_BYTES / MiB,
    );
  });

  test("distinct images past the budget are not read", async () => {
    // 40 images of 1 MiB: past the 32 MiB budget (a 40 MiB reference
    // case at a small scale).
    const result = await docxDraft("Heavy.docx", distinct(40, MiB));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const total = (result.draft.images ?? []).reduce(
      (sum, image) => sum + image.byteLength,
      0,
    );
    expect(total).toBeLessThanOrEqual(MAX_DOCX_IMAGE_BYTES);
    expect(result.draft.html.join("")).toContain(
      `${result.draft.imagePrefix}${OVER_BUDGET}`,
    );
  });

  test("an over-budget reference resolves as over the budget", async () => {
    const result = await docxDraft("Heavy.docx", distinct(40, MiB));
    if (!result.ok) throw new Error(result.failure);
    const prefix = result.draft.imagePrefix as string;
    const finished = await finishDraft(result.draft, {
      htmlToBlocks: (): JSONContent[] => [
        { type: "image", attrs: { src: `${prefix}${OVER_BUDGET}` } },
      ],
      prepareImageBytes: async () => ({
        ok: true,
        src: "data:image/png;base64,AA==",
      }),
    });
    expect(finished.imagesOverBudget).toBe(1);
  });
});
