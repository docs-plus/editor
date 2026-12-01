/**
 * The import worker (P2.8b review): Markdown converts off the renderer
 * thread, and a file that makes Tiptap's tokenizers crawl (quadratic on
 * `"*a "` repeated) is killed at the timeout instead of freezing the
 * window. The next file gets a fresh worker.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { type Converter, createConverter } from "@/lib/import/convert-client";
import { MAX_MARKDOWN_FILE_BYTES } from "@/lib/import/single-file";

import { docxFixture } from "../../../helpers/docx-fixture";

const enc = (text: string) => new TextEncoder().encode(text);
const spawn = () =>
  new Worker(
    new URL("../../../../lib/import/convert-worker.ts", import.meta.url),
    { type: "module" },
  );

let converter: Converter | null = null;
afterEach(() => {
  converter?.dispose();
  converter = null;
});

describe("the import worker", () => {
  test("converts a Markdown file and hands back the state", async () => {
    converter = createConverter({ createWorker: spawn });
    const result = await converter.convert(
      "a.md",
      enc("# Trip\n\nPack **light**."),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.title).toBe("Trip");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, result.file.state);
    expect(doc.getXmlFragment("default").toString()).toContain("light");
    doc.destroy();
  });

  test("an engine draft (IM1): JSON with the HTML handed over, never parsed here", async () => {
    converter = createConverter({ createWorker: spawn });
    const result = await converter.convertDocument(
      "a.md",
      enc("# Trip\n\n==hl== [[Note]]\n\n<div>raw</div>\n"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.title).toBe("Trip");
    expect(result.draft.html).toEqual(["<div>raw</div>\n"]);
    expect(result.draft.notes.noteLinks).toBe(1);
  });

  test("the last step (finished JSON to a state) runs in the worker", async () => {
    converter = createConverter({ createWorker: spawn });
    const result = await converter.encodeDocument(
      {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "T" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "body" }] },
        ],
      },
      "",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.title).toBe("T");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, result.doc.state);
    expect(doc.getXmlFragment("default").toString()).toContain("body");
    doc.destroy();
  });

  test("a Word file converts in the worker, mammoth loaded there (IM3)", async () => {
    converter = createConverter({ createWorker: spawn });
    const result = await converter.convertDocument(
      "Report.docx",
      docxFixture(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.title).toBe("Quarterly report");
    expect(result.draft.notes.wordComments).toBe(1);
  });

  test("the bytes are transferred to the worker, not copied", async () => {
    converter = createConverter({ createWorker: spawn });
    const bytes = enc("# Moved");
    const result = await converter.convert("a.md", bytes);
    expect(result.ok).toBe(true);
    // A transferred buffer is detached on this side.
    expect(bytes.byteLength).toBe(0);
  });

  test("a view into a larger buffer moves only its own bytes", async () => {
    converter = createConverter({ createWorker: spawn });
    const backing = enc("xx# Slice");
    const view = backing.subarray(2);
    const result = await converter.convert("a.md", view);
    expect(result.ok && result.file.title).toBe("Slice");
    expect(backing.byteLength).toBe(9);
  });

  test("a pathological file is killed at the timeout; the next one converts", async () => {
    converter = createConverter({ createWorker: spawn, timeoutMs: 1_000 });
    const hostile = enc("*a ".repeat(Math.floor(MAX_MARKDOWN_FILE_BYTES / 3)));
    const started = performance.now();
    const killed = await converter.convert("evil.md", hostile);
    const elapsed = performance.now() - started;
    expect(killed).toEqual({ ok: false, failure: "too_slow" });
    // Back within the timeout plus scheduling, not after the parse.
    expect(elapsed).toBeLessThan(3_000);
    const next = await converter.convert("ok.md", enc("# Fine"));
    expect(next.ok).toBe(true);
  }, 20_000);

  test("Markdown prose at the cap converts well under the 20 s timeout", async () => {
    converter = createConverter({ createWorker: spawn });
    const paragraph = `${"The quick brown fox jumps over the lazy dog, *twice*. ".repeat(12)}\n\n`;
    const prose = paragraph.repeat(
      Math.floor((MAX_MARKDOWN_FILE_BYTES - 16) / paragraph.length),
    );
    const started = performance.now();
    const result = await converter.convert(
      "long.md",
      enc(`# Long\n\n${prose}`),
    );
    const elapsed = performance.now() - started;
    expect(result.ok).toBe(true);
    expect(elapsed).toBeLessThan(5_000);
  }, 30_000);

  test("a worker that can't start fails the file, never runs it here", async () => {
    converter = createConverter({
      createWorker: () => {
        throw new Error("no workers");
      },
    });
    expect(await converter.convert("a.md", enc("# A"))).toEqual({
      ok: false,
      failure: "unreadable",
    });
  });
});
