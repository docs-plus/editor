import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { checkImport } from "@/lib/doc-migrations/import-guard";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import { extractLinks } from "@/lib/links/extract-links";
import {
  countPrivateDocLinks,
  stripPrivateDocLinks,
} from "@/lib/links/strip-private-links";
import { findDisallowedSchemaNames } from "@/lib/security/hocus-document-guard";

/**
 * Smart chips in stored documents (§4.2a): the headless schema reads them,
 * Markdown writes their label, the links pass and share consent count them,
 * local imports accept them, and the sandbox's Hocus refuses them.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

const doc = (...inline: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: {
        level: 1,
        "data-toc-id": "00000000-0000-4000-8000-000000000001",
      },
      content: [{ type: "text", text: "Notes" }],
    },
    { type: "paragraph", content: inline },
  ],
});
const chip = (key: string, label: string): JSONContent => ({
  type: "docChip",
  attrs: { href: `tinydocy:doc/${key}`, label },
});

describe("chips in stored documents", () => {
  const ydoc = () =>
    jsonToYDoc(
      doc(
        { type: "text", text: "See " },
        chip(KEY, "Q4 *budget*"),
        { type: "text", text: " and " },
        chip(OTHER, "Plans"),
      ),
    );

  it("export as their label, escaped, never a tinydocy: link", () => {
    const markdown = exportMarkdown(ydoc(), { tags: [] });
    expect(markdown).toContain("See Q4 \\*budget\\* and Plans");
    expect(markdown).not.toContain("tinydocy:");
  });

  it("are links for the links pass, with their label as text", () => {
    const rows = extractLinks(ydoc().getXmlFragment("default"));
    expect(rows.map((row) => [row.key, row.text])).toEqual([
      [KEY, "Q4 *budget*"],
      [OTHER, "Plans"],
    ]);
    expect(rows[0].context).toContain("See Q4 *budget* and Plans");
  });

  it("count for share consent, and a private chip becomes its label", () => {
    const fragment = ydoc().getXmlFragment("default");
    expect(countPrivateDocLinks(fragment, new Set([OTHER]))).toBe(1);
    expect(stripPrivateDocLinks(fragment, new Set([OTHER]))).toBe(1);
    expect(fragment.toString()).not.toContain(KEY);
    expect(fragment.toString()).toContain("Q4 *budget*");
    expect(countPrivateDocLinks(fragment, new Set([OTHER]))).toBe(0);
  });

  it("are accepted by a local import", () => {
    expect(checkImport(Y.encodeStateAsUpdate(ydoc()))).toEqual({ ok: true });
  });

  it("are refused by the sandbox's Hocus (schema_rejected)", () => {
    expect(findDisallowedSchemaNames(Y.encodeStateAsUpdate(ydoc()))).toEqual([
      "docChip",
    ]);
  });
});
