/**
 * The web build's desktop-only probe (scripts/check-web-build.ts): it finds
 * each marker in any static script or stylesheet, and passes clean output.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  DESKTOP_ONLY_MARKERS,
  findDesktopOnlyCode,
} from "@/scripts/check-web-build";

let root: string;

function write(rel: string, content: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "web-build-"));
  write("static/chunks/editor.js", "console.log('editor');");
  write("static/chunks/app.css", ".tiptap{color:red}");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("findDesktopOnlyCode", () => {
  it("passes a build without desktop-only code", () => {
    expect(findDesktopOnlyCode(root)).toEqual([]);
  });

  it.each(Object.keys(DESKTOP_ONLY_MARKERS))("finds %p", (marker) => {
    write("static/chunks/nested/leak.js", `x("${marker}")`);
    expect(findDesktopOnlyCode(root)).toEqual([
      { file: join(root, "static/chunks/nested/leak.js"), marker },
    ]);
  });

  it("reads stylesheets too", () => {
    write("static/chunks/gate.css", ".remote-media__load{color:red}");
    expect(findDesktopOnlyCode(root).map((hit) => hit.marker)).toEqual([
      "remote-media__load",
    ]);
  });
});
