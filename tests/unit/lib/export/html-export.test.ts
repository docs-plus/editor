/**
 * P2.8+ HTML export: one inert page. No script can run (CSP meta, no
 * handlers, no `javascript:` links), embeds become links, `asset:` images
 * keep their refs for main to inline, and the same document always gives
 * the same page.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import {
  exportImageFileName,
  imageDataUrl,
  imageFolderName,
  relativeImageLink,
  truncateUtf8,
} from "@/lib/export/export-images";
import { documentToHtml } from "@/lib/export/html-export";
import { encodedTinydocSize, encodeTinydoc } from "@/lib/tinydoc/format";

const HEX = "ab".repeat(32);

const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Plan <b>" }],
    },
    ...content,
  ],
});

describe("documentToHtml", () => {
  test("a complete, script-free page titled after the document", () => {
    const html = documentToHtml(
      doc(
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "bad",
              marks: [
                { type: "hyperlink", attrs: { href: "javascript:alert(1)" } },
              ],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "good",
              marks: [
                { type: "hyperlink", attrs: { href: "https://example.com" } },
              ],
            },
          ],
        },
        { type: "image", attrs: { src: `asset:sha256-${HEX}`, alt: "map" } },
      ),
      "Plan <b>",
    );
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Plan &lt;b&gt;</title>");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("contenteditable");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain(`src="asset:sha256-${HEX}"`);
    expect(html).toContain("img-src data:;");
    expect(documentToHtml(doc(), "x")).toBe(documentToHtml(doc(), "x"));
  });

  test("a remote image becomes a link: opening the page requests nothing", () => {
    const html = documentToHtml(
      doc(
        {
          type: "image",
          attrs: { src: "https://images.example.com/a.png", alt: "Map" },
        },
        {
          type: "image",
          attrs: { src: "https://images.example.com/b.png", alt: "" },
        },
      ),
      "Trip",
    );
    expect(html).not.toMatch(/<img[^>]+src="https:/);
    expect(html).toContain('<a href="https://images.example.com/a.png"');
    expect(html).toContain(">Map</a>");
    expect(html).toContain(">https://images.example.com/b.png</a>");
    expect(html).not.toContain("img-src data: https:");
  });
});

describe("export image names", () => {
  test("files are numbered in document order with the digest's prefix", () => {
    expect(exportImageFileName(3, HEX, "image/jpeg")).toBe("3-abababab.jpg");
    expect(exportImageFileName(1, HEX, "image/webp")).toBe("1-abababab.webp");
  });

  test("the folder follows the saved name; links survive spaces and parentheses", () => {
    expect(imageFolderName("Plan (v2).md")).toBe("Plan (v2)-images");
    expect(imageFolderName(".md")).toBe(".md-images");
    const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
    for (const long of [
      "x".repeat(300),
      "計画".repeat(100),
      "🙂".repeat(100),
    ]) {
      const folder = imageFolderName(`${long}.md`);
      expect(bytes(`${folder}-100`)).toBeLessThanOrEqual(255);
      expect(folder.endsWith("-images")).toBe(true);
      // No lone surrogate: the name round-trips through UTF-8.
      expect(new TextDecoder().decode(new TextEncoder().encode(folder))).toBe(
        folder,
      );
      expect(folder.isWellFormed()).toBe(true);
    }
    expect(truncateUtf8("a🙂b", 4)).toBe("a");
    expect(truncateUtf8("a🙂b", 5)).toBe("a🙂");
    expect(relativeImageLink("Plan (v2)-images", "1-ab.png")).toBe(
      "Plan%20%28v2%29-images/1-ab.png",
    );
    expect(relativeImageLink("Café ]-images", "1.png")).toBe(
      "Caf%C3%A9%20%5D-images/1.png",
    );
  });

  test("data URLs are base64 of the bytes", () => {
    expect(imageDataUrl(new Uint8Array([1, 2, 3]), "image/png")).toBe(
      "data:image/png;base64,AQID",
    );
  });
});

describe("encodedTinydocSize (P2.8+ cap)", () => {
  test("is exactly the encoded file's length", () => {
    const state = new Uint8Array(1234);
    const assets = [
      { hex: "a".repeat(64), mime: "image/png", bytes: new Uint8Array(300) },
      { hex: "b".repeat(64), mime: "image/jpeg", bytes: new Uint8Array(42) },
    ];
    const lineage = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const file = encodeTinydoc({
      state,
      lineage,
      schema: 3,
      savedAt: 1_700_000_000_000,
      assets,
    });
    expect(
      encodedTinydocSize({
        stateBytes: state.byteLength,
        lineage,
        schema: 3,
        savedAt: 1_700_000_000_000,
        assets: assets.map(({ hex, mime, bytes }) => ({
          hex,
          mime,
          size: bytes.byteLength,
        })),
      }),
    ).toBe(file.byteLength);
  });
});

describe("exported table borders", () => {
  const style = () => {
    const html = documentToHtml(doc(), "Plan");
    const css = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    const print = css.indexOf("@media print");
    return { screen: css.slice(0, print), print: css.slice(print) };
  };

  test("on screen: separated, each edge drawn once (Gecko lays collapsed rowspans out quadratically, #438)", () => {
    const { screen } = style();
    expect(screen).toContain(
      "table { border-collapse: separate; border-spacing: 0; border-top: 1px solid rgba(127, 127, 127, 0.4); border-left: 1px solid rgba(127, 127, 127, 0.4); }",
    );
    expect(screen).toContain(
      "td, th { border: 0 solid rgba(127, 127, 127, 0.4); border-right-width: 1px; border-bottom-width: 1px;",
    );
    expect(screen).not.toContain("collapse;");
  });

  test("printed: collapsed, so a table split across pages keeps its edges", () => {
    const { print } = style();
    expect(print).toContain("table { border-collapse: collapse; border: 0; }");
    expect(print).toContain("td, th { border-width: 1px; }");
  });
});
