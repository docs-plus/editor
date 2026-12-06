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
  IMAGE_STORE_HOST_TEXT,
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

describe("the X link card with the library on (#474)", () => {
  const CARD = "x-link-card__open";
  /** The image store host's chunk, which loads the card's stylesheet. */
  const host = () => {
    write(
      "static/chunks/host.js",
      `x("${IMAGE_STORE_HOST_TEXT}");x("${CARD}");load("static/chunks/card.css")`,
    );
    write("static/chunks/card.css", `.${CARD}{color:red}`);
  };
  const markers = (libraryOn: boolean) =>
    findDesktopOnlyCode(root, { libraryOn })
      .map((hit) => ({
        file: hit.file.replace(`${root}/`, ""),
        marker: hit.marker,
      }))
      .sort((a, b) => a.file.localeCompare(b.file));

  it("is allowed in the image store host's chunk and its own stylesheet", () => {
    host();
    expect(markers(true)).toEqual([]);
  });

  it("is still refused with the library off", () => {
    host();
    expect(markers(false)).toEqual([
      { file: "static/chunks/card.css", marker: CARD },
      { file: "static/chunks/host.js", marker: CARD },
    ]);
  });

  it("is refused in any other chunk, such as the share view's", () => {
    host();
    write("static/chunks/share.js", `x("${CARD}")`);
    expect(markers(true)).toEqual([
      { file: "static/chunks/share.js", marker: CARD },
    ]);
  });

  it("is refused in a stylesheet another chunk loads too", () => {
    host();
    write("static/chunks/share.js", `load("static/chunks/card.css")`);
    expect(markers(true)).toEqual([
      { file: "static/chunks/card.css", marker: CARD },
    ]);
  });

  it("allows no other desktop-only code in the host's chunk", () => {
    write(
      "static/chunks/host.js",
      `x("${IMAGE_STORE_HOST_TEXT}");x("remote-media__load")`,
    );
    expect(markers(true)).toEqual([
      { file: "static/chunks/host.js", marker: "remote-media__load" },
    ]);
  });
});
