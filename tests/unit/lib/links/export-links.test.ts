import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import {
  type ExportedFile,
  headingSlugs,
  relativePath,
  relinkForExportAll,
  slugify,
  stripDocLinks,
} from "@/lib/links/export-links";

/** Document links in exports (search-linking §4.7, LK5). */
const key = (n: number) => n.toString(16).padStart(32, "0");
const toc = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const link = (
  value: string,
  href: string,
  marks: JSONContent["marks"] = [],
): JSONContent => ({
  type: "text",
  text: value,
  marks: [...(marks ?? []), { type: "hyperlink", attrs: { href } }],
});
const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});
const inline = (out: JSONContent) => out.content?.[0].content;

describe("slugs", () => {
  it("slugify is GitHub-style in any script", () => {
    expect(slugify("Q4 Budget: Travel & Hotels!")).toBe(
      "q4-budget-travel--hotels",
    );
    expect(slugify("  گزارش سالانه ۱۴۰۳ ")).toBe("گزارش-سالانه-۱۴۰۳");
    expect(slugify("Café_notes-2")).toBe("café_notes-2");
  });

  it("numbers duplicates as -1, -2", () => {
    expect([
      ...headingSlugs([
        { tocId: "a", text: "Notes" },
        { tocId: "b", text: "Notes" },
        { tocId: "c", text: "notes" },
        { tocId: "d", text: "Other" },
      ]).values(),
    ]).toEqual(["notes", "notes-1", "notes-2", "other"]);
  });

  it("relativePath walks up and encodes each segment", () => {
    expect(relativePath("Work/Plans.md", "Finance/Q4 budget.md")).toBe(
      "../Finance/Q4%20budget.md",
    );
    expect(relativePath("Work/Plans.md", "Work/Notes.md")).toBe("Notes.md");
    expect(relativePath("Home.md", "Work/A/B.md")).toBe("Work/A/B.md");
  });
});

describe("stripDocLinks (single-document export)", () => {
  it("keeps the text of document links and drops only their mark", () => {
    const bold = { type: "bold" };
    const out = stripDocLinks(
      doc(
        link("Q4 budget", `tinydocy:doc/${key(1)}`, [bold]),
        link("here", `tinydocy:here#${toc(1)}`),
        link("odd", "TINYDOCY:doc/x"),
        link("web", "https://example.com"),
      ),
    );
    expect(inline(out)).toEqual([
      { type: "text", text: "Q4 budget", marks: [bold] },
      { type: "text", text: "here" },
      { type: "text", text: "odd" },
      link("web", "https://example.com"),
    ]);
  });

  it("returns the same object when there is nothing to strip", () => {
    const input = doc(link("web", "https://example.com"));
    expect(stripDocLinks(input)).toBe(input);
  });
});

describe("relinkForExportAll", () => {
  const files = new Map<string, ExportedFile>([
    [
      key(1),
      {
        path: "Work/Plans.md",
        headings: [
          { tocId: toc(1), text: "Plans" },
          { tocId: toc(2), text: "Risks" },
        ],
      },
    ],
    [
      key(2),
      {
        path: "Finance/Q4 budget.md",
        headings: [
          { tocId: toc(3), text: "Q4 budget" },
          { tocId: toc(4), text: "Travel" },
          { tocId: toc(5), text: "Travel" },
        ],
      },
    ],
  ]);
  const source = files.get(key(1)) as ExportedFile;

  it("points links at the exported files with heading slugs", () => {
    const out = relinkForExportAll(
      doc(
        link("budget", `tinydocy:doc/${key(2)}`),
        link("travel", `tinydocy:doc/${key(2)}#${toc(5)}`),
        link("risks", `tinydocy:here#${toc(2)}`),
        link("self", `tinydocy:doc/${key(1)}#${toc(2)}`),
        link("web", "https://example.com"),
      ),
      { files, source },
    );
    expect(inline(out)?.map((node) => node.marks?.[0]?.attrs?.href)).toEqual([
      "../Finance/Q4%20budget.md",
      "../Finance/Q4%20budget.md#travel-1",
      "#risks",
      "#risks",
      "https://example.com",
    ]);
  });

  it("makes links to documents outside the export, gone headings here and broken links plain text", () => {
    const out = relinkForExportAll(
      doc(
        link("trashed", `tinydocy:doc/${key(9)}`),
        link("gone", `tinydocy:here#${toc(99)}`),
        link("later", "tinydocy:board/x"),
        link("gone heading", `tinydocy:doc/${key(2)}#${toc(99)}`),
      ),
      { files, source },
    );
    expect(inline(out)).toEqual([
      { type: "text", text: "trashed" },
      { type: "text", text: "gone" },
      { type: "text", text: "later" },
      link("gone heading", "../Finance/Q4%20budget.md"),
    ]);
  });
});
