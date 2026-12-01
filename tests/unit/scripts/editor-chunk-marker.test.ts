import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { measureEditorChunk } from "@/scripts/check-editor-chunk-size";

const MARKER = "Main content area, start typing to enter text.";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

describe("measureEditorChunk", () => {
  it("takes the editor's chunk, not the English catalog that holds the marker too", () => {
    const next = mkdtempSync(join(tmpdir(), "chunk-marker-"));
    dirs.push(next);
    const chunks = join(next, "static", "chunks");
    mkdirSync(chunks, { recursive: true });
    // The catalog sorts first and is small; the editor is large.
    writeFileSync(
      join(chunks, "0-catalog.js"),
      `o.exports={"core.aria":"${MARKER}"}`,
    );
    writeFileSync(
      join(chunks, "1-editor.js"),
      `${"x".repeat(5000)}"${MARKER}"`,
    );
    writeFileSync(join(chunks, "2-shared.js"), "shared");
    writeFileSync(
      join(chunks, "3-app.js"),
      'Promise.all(["static/chunks/1-editor.js","static/chunks/2-shared.js"]);Promise.all(["static/chunks/0-catalog.js"])',
    );
    // The home route's entry chunks (its client reference manifest).
    mkdirSync(join(next, "server", "app"), { recursive: true });
    writeFileSync(
      join(next, "server", "app", "page_client-reference-manifest.js"),
      'globalThis.m={"entryJSFiles":{"[project]/app/page":["static/chunks/3-app.js"]}}',
    );
    expect(measureEditorChunk(next).files).toEqual([
      "static/chunks/1-editor.js",
      "static/chunks/2-shared.js",
    ]);
  });
});
