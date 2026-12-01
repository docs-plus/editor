import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import {
  emptyCounts,
  type ImportedNote,
  keptAsTextLine,
  linkImportedNote,
  linkImportSummary,
  NoteMap,
} from "@/lib/links/import-links";

/** "Link imported notes": every row of search-linking §4.9's table (LK5). */
const key = (n: number) => n.toString(16).padStart(32, "0");
const toc = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const NOTES: ImportedNote[] = [
  {
    docId: "home",
    linkKey: key(1),
    relativePath: "Home.md",
    headings: [
      { tocId: toc(1), text: "Home" },
      { tocId: toc(2), text: "Later" },
    ],
  },
  {
    docId: "budget",
    linkKey: key(2),
    relativePath: "Work/Q4 budget.md",
    headings: [
      { tocId: toc(3), text: "Q4 budget" },
      { tocId: toc(4), text: "Travel" },
      { tocId: toc(5), text: "Café costs" },
    ],
  },
  {
    docId: "plans",
    linkKey: key(3),
    relativePath: "Work/Plans.md",
    headings: [],
  },
  {
    docId: "old-plans",
    linkKey: key(4),
    relativePath: "Archive/Old/Plans.md",
    headings: [],
  },
];
const notes = new NoteMap(NOTES);
const self = NOTES[0];

const para = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});
const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };
const linked = (value: string, href: string): JSONContent =>
  text(value, [{ type: "hyperlink", attrs: { href } }]);

function run(doc: JSONContent, from: ImportedNote = self) {
  return linkImportedNote(doc, { notes, self: from });
}

describe("NoteMap", () => {
  it("resolves basenames case-insensitively, the shortest path when ambiguous", () => {
    expect(notes.wikilink("q4 BUDGET")?.docId).toBe("budget");
    expect(notes.wikilink("Plans")?.docId).toBe("plans");
    expect(notes.wikilink("Old/Plans")?.docId).toBe("old-plans");
    expect(notes.wikilink("Work/Plans.md")?.docId).toBe("plans");
    expect(notes.wikilink("Nope")).toBeNull();
  });

  it("resolves relative Markdown paths from the linking note's folder", () => {
    expect(notes.relative("Work/Q4 budget.md", "../Home.md")?.docId).toBe(
      "home",
    );
    expect(notes.relative("Home.md", "./Work/Q4%20budget.md")?.docId).toBe(
      "budget",
    );
    expect(notes.relative("Home.md", "Work/%E0%A4%A.md")).toBeNull();
    // Above the imported folder is never one of its notes.
    expect(notes.relative("Home.md", "../Home.md")).toBeNull();
    expect(notes.relative("Work/Plans.md", "../../Home.md")).toBeNull();
  });
});

describe("linkImportedNote", () => {
  const rows: [string, string, { text: string; href: string } | null][] = [
    [
      "[[Q4 budget]]",
      "",
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ],
    [
      "[[Work/Q4 budget]]",
      "",
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ],
    [
      "[[Q4 budget|the numbers]]",
      "",
      { text: "the numbers", href: `tinydocy:doc/${key(2)}` },
    ],
    [
      "[[Q4 budget#travel]]",
      "",
      { text: "Q4 budget › Travel", href: `tinydocy:doc/${key(2)}#${toc(4)}` },
    ],
    [
      "[[Q4 budget#Costs#Cafe costs]]",
      "",
      {
        text: "Q4 budget › Café costs",
        href: `tinydocy:doc/${key(2)}#${toc(5)}`,
      },
    ],
    [
      "[[Q4 budget#No such]]",
      "",
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ],
    ["[[#Later]]", "", { text: "Later", href: `tinydocy:here#${toc(2)}` }],
    [
      "[[Q4 budget#^abc]]",
      "blocks",
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ],
    ["![[Plans]]", "embeds", { text: "Plans", href: `tinydocy:doc/${key(3)}` }],
    [
      "[numbers](Work/Q4%20budget.md#travel)",
      "",
      { text: "numbers", href: `tinydocy:doc/${key(2)}#${toc(4)}` },
    ],
    ["[[Missing]]", "notImported", null],
    ["[[#Nowhere]]", "notImported", null],
    ["[gone](Gone.md)", "notImported", null],
  ];
  for (const [source, counter, expected] of rows) {
    it(`${source} → ${expected ? expected.href.replace(/[0-9a-f-]{32,36}/g, "…") : "kept as text"}`, () => {
      const { doc, counts, changed } = run(para(text(`See ${source}.`)));
      expect(counts.total).toBe(1);
      if (counter) expect(counts[counter as keyof typeof counts]).toBe(1);
      if (!expected) {
        expect(changed).toBe(false);
        expect(counts.notImported).toBe(1);
        return;
      }
      expect(counts.linked).toBe(1);
      expect(doc.content?.[0].content).toEqual([
        text("See "),
        linked(expected.text, expected.href),
        text("."),
      ]);
    });
  }

  it("relinks text already linked to a relative .md file, keeps other marks", () => {
    const bold = { type: "bold" };
    const { doc, counts } = run(
      para({
        type: "text",
        text: "home",
        marks: [
          bold,
          { type: "hyperlink", attrs: { href: "../Home.md#later" } },
        ],
      }),
      NOTES[1],
    );
    expect(counts).toMatchObject({ total: 1, linked: 1 });
    expect(doc.content?.[0].content?.[0].marks).toEqual([
      bold,
      {
        type: "hyperlink",
        attrs: { href: `tinydocy:doc/${key(1)}#${toc(2)}` },
      },
    ]);
  });

  it("never rewrites inline code, code blocks, web links or image embeds", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        para(text("[[Q4 budget]]", [{ type: "inlineCode" }]))
          .content?.[0] as JSONContent,
        { type: "codeBlock", content: [text("[[Q4 budget]]")] },
        para(linked("[[Q4 budget]]", "https://example.com"))
          .content?.[0] as JSONContent,
        para(text("![[diagram.png]]")).content?.[0] as JSONContent,
      ],
    };
    const result = run(doc);
    expect(result.changed).toBe(false);
    expect(result.doc).toBe(doc);
    expect(result.counts.total).toBe(0);
  });

  it("links several in one text node and keeps its marks on each piece", () => {
    const italic = [{ type: "italic" }];
    const { doc } = run(para(text("[[Q4 budget]] and [[Plans]]", italic)));
    expect(doc.content?.[0].content).toEqual([
      text("Q4 budget", [
        ...italic,
        { type: "hyperlink", attrs: { href: `tinydocy:doc/${key(2)}` } },
      ]),
      text(" and ", italic),
      text("Plans", [
        ...italic,
        { type: "hyperlink", attrs: { href: `tinydocy:doc/${key(3)}` } },
      ]),
    ]);
  });
});

describe("the result sheet (§8)", () => {
  it("says what was linked and what stays text", () => {
    expect(
      linkImportSummary({
        total: 52,
        linked: 40,
        notImported: 12,
        blocks: 4,
        embeds: 2,
      }),
    ).toEqual([
      "Linked 40 of 52 links between notes.",
      "12 point to notes that weren't imported. They stay as text.",
      "4 links to blocks now point to their notes.",
      "Embedded notes became links.",
    ]);
    expect(
      linkImportSummary({ ...emptyCounts(), total: 1, linked: 1 }),
    ).toEqual(["Linked 1 of 1 link between notes."]);
    expect(keptAsTextLine(52, "[[Project]]")).toBe(
      "52 links between notes were kept as text, like [[Project]].",
    );
  });
});
