import { describe, expect, it } from "bun:test";

import {
  headingStepGroup,
  linkableHeadings,
  linkFor,
  looksLikeUrl,
  markTitle,
  type PickerHeading,
  pickerGroups,
  shortPath,
} from "@/lib/links/link-picker-model";
import type { DocumentEntry, FolderEntry } from "@/lib/platform/document-index";

/** The ⌘K picker's rows (search-linking §4.2, LK2). */
const key = (n: number) => n.toString(16).padStart(32, "0");
const toc = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const FOLDERS: FolderEntry[] = [
  { id: "f-work", name: "Work", parentId: null, createdAt: 1 },
  { id: "f-fin", name: "Finance", parentId: "f-work", createdAt: 1 },
  { id: "f-q4", name: "Q4", parentId: "f-fin", createdAt: 1 },
];
const DOCS: DocumentEntry[] = [
  {
    id: "d-here",
    title: "Planning",
    createdAt: 1,
    linkKey: key(1),
    openedAt: 9,
  },
  {
    id: "d-budget",
    title: "Q4 budget",
    createdAt: 2,
    linkKey: key(2),
    folderId: "f-q4",
    openedAt: 5,
  },
  {
    id: "d-cafe",
    title: "Café notes",
    createdAt: 3,
    linkKey: key(3),
    openedAt: 7,
  },
  // No key (a row from before the seam): never listed.
  { id: "d-nokey", title: "Q4 old", createdAt: 4, openedAt: 8 },
  { id: "d-closed", title: "Q4 travel", createdAt: 5, linkKey: key(5) },
];
const library = { items: DOCS, folders: FOLDERS };

const HERE: PickerHeading[] = [
  { tocId: toc(1), text: "Planning", level: 1, title: true },
  { tocId: toc(2), text: "Budget assumptions", level: 2 },
  { tocId: "", text: "No id yet", level: 2 },
  { tocId: toc(3), text: "", level: 3 },
];

describe("looksLikeUrl", () => {
  const cases: [string, boolean][] = [
    ["https://example.com", true],
    ["mailto:me@example.com", true],
    ["www.example.com", true],
    ["example.com", true],
    ["example.com/a?b", true],
    ["me@example.org", true],
    ["q4 budget", false],
    ["budget", false],
    ["Q4", false],
    ["v1.2", false],
    ["", false],
    ["   ", false],
    ["Café notes", false],
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text)} → ${expected}`, () => {
      expect(looksLikeUrl(text)).toBe(expected);
    });
  }
});

describe("pickerGroups", () => {
  it("lists recent documents and this document's headings with no query", () => {
    const groups = pickerGroups({
      library,
      query: "",
      currentDocId: "d-here",
      hereHeadings: HERE,
    });
    expect(groups.map((group) => group.label)).toEqual([
      "Documents",
      "In this document",
    ]);
    // Recency order; the open document and the keyless row are left out;
    // a never-opened document waits for a query.
    expect(
      groups[0].rows.map((row) => row.kind === "doc" && row.docId),
    ).toEqual(["d-cafe", "d-budget"]);
    // The title and the heading with no id are left out; blank is Untitled.
    expect(groups[1].rows).toEqual([
      {
        kind: "here",
        tocId: toc(2),
        text: "Budget assumptions",
        level: 2,
        ranges: [],
      },
      { kind: "here", tocId: toc(3), text: "Untitled", level: 3, ranges: [] },
    ]);
  });

  it("matches titles and folders accent- and case-insensitively", () => {
    const [docs] = pickerGroups({
      library,
      query: "cafe",
      currentDocId: "d-here",
      hereHeadings: [],
    });
    expect(docs.rows).toEqual([
      {
        kind: "doc",
        docId: "d-cafe",
        key: key(3),
        title: "Café notes",
        ranges: [[0, 4]],
        path: [],
      },
    ]);
    const [byFolder] = pickerGroups({
      library,
      query: "finance",
      currentDocId: null,
      hereHeadings: [],
    });
    expect(byFolder.rows.map((row) => row.kind === "doc" && row.docId)).toEqual(
      ["d-budget"],
    );
  });

  it("never lists the open document, even when it matches", () => {
    const groups = pickerGroups({
      library,
      query: "planning",
      currentDocId: "d-here",
      hereHeadings: HERE,
    });
    expect(groups).toEqual([]);
  });

  it("matches this document's headings by word", () => {
    const groups = pickerGroups({
      library,
      query: "assum",
      currentDocId: "d-here",
      hereHeadings: HERE,
    });
    expect(groups).toEqual([
      {
        id: "here",
        label: "In this document",
        rows: [
          {
            kind: "here",
            tocId: toc(2),
            text: "Budget assumptions",
            level: 2,
            ranges: [[7, 12]],
          },
        ],
      },
    ]);
  });

  it("caps each group", () => {
    const many = Array.from({ length: 20 }, (_, n) => ({
      id: `d-${n}`,
      title: `Doc ${n}`,
      createdAt: n,
      linkKey: key(100 + n),
    }));
    const [docs] = pickerGroups({
      library: { items: many, folders: [] },
      query: "doc",
      currentDocId: null,
      hereHeadings: [],
      limit: 5,
    });
    expect(docs.rows).toHaveLength(5);
  });
});

describe("the heading step", () => {
  const doc = { docId: "d-budget", key: key(2), title: "Q4 budget" };
  const headings: PickerHeading[] = [
    { tocId: toc(10), text: "Q4 budget", level: 1, title: true },
    { tocId: toc(11), text: "Travel", level: 2 },
    { tocId: toc(12), text: "Approvals", level: 2 },
  ];

  it("starts with Whole document, then the headings below the title", () => {
    const group = headingStepGroup(doc, headings, "");
    expect(group.label).toBe("Q4 budget");
    expect(group.rows.map((row) => row.kind)).toEqual([
      "whole",
      "heading",
      "heading",
    ]);
  });

  it("shows only Whole document while headings load", () => {
    expect(headingStepGroup(doc, null, "").rows).toEqual([
      { kind: "whole", ...doc },
    ]);
  });

  it("filters headings by the query", () => {
    const rows = headingStepGroup(doc, headings, "appr").rows;
    expect(
      rows.map((row) => (row.kind === "heading" ? row.text : row.kind)),
    ).toEqual(["whole", "Approvals"]);
  });

  it("drops the title and headings without an id", () => {
    expect(
      linkableHeadings([
        { tocId: toc(1), text: "Title", level: 1, title: true },
        { tocId: "", text: "x", level: 2 },
        { tocId: toc(2), text: "y", level: 2 },
      ]),
    ).toEqual([{ tocId: toc(2), text: "y", level: 2 }]);
  });
});

describe("linkFor", () => {
  it("links each row kind with its inserted text", () => {
    expect(
      linkFor({
        kind: "doc",
        docId: "d",
        key: key(2),
        title: "Q4 budget",
        ranges: [],
        path: [],
      }),
    ).toEqual({ href: `tinydocy:doc/${key(2)}`, text: "Q4 budget" });
    expect(
      linkFor({ kind: "whole", docId: "d", key: key(2), title: "Q4 budget" }),
    ).toEqual({
      href: `tinydocy:doc/${key(2)}`,
      text: "Q4 budget",
    });
    expect(
      linkFor({
        kind: "heading",
        docId: "d",
        key: key(2),
        title: "Q4 budget",
        tocId: toc(11),
        text: "Travel",
        level: 2,
        ranges: [],
      }),
    ).toEqual({
      href: `tinydocy:doc/${key(2)}#${toc(11)}`,
      text: "Q4 budget › Travel",
    });
    expect(
      linkFor({
        kind: "here",
        tocId: toc(2),
        text: "Budget assumptions",
        level: 2,
        ranges: [],
      }),
    ).toEqual({ href: `tinydocy:here#${toc(2)}`, text: "Budget assumptions" });
  });
});

describe("shortPath", () => {
  it("keeps one or two folders, collapses deeper paths from the start", () => {
    expect(shortPath([])).toBe("");
    expect(shortPath(["Work"])).toBe("Work");
    expect(shortPath(["Work", "Finance"])).toBe("Work › Finance");
    expect(shortPath(["Work", "Finance", "Q4"])).toBe("… › Finance › Q4");
  });
});

describe("markTitle (closed documents, #256 review)", () => {
  const rows = [
    { tocId: toc(20), text: "Intro", level: 2 },
    { tocId: toc(21), text: "Plan", level: 2 },
  ];

  it("keeps an Untitled document's first section (its blank title has no row)", () => {
    const marked = markTitle(rows, "");
    expect(linkableHeadings(marked).map((h) => h.text)).toEqual([
      "Intro",
      "Plan",
    ]);
  });

  it("marks the first row when it is the stored title", () => {
    const marked = markTitle(
      [{ tocId: toc(22), text: "Q4  budget ", level: 1 }, ...rows],
      "Q4 budget",
    );
    expect(linkableHeadings(marked).map((h) => h.text)).toEqual([
      "Intro",
      "Plan",
    ]);
  });

  it("keeps a first section that only differs from the title", () => {
    expect(
      linkableHeadings(markTitle(rows, "Plans")).map((h) => h.text),
    ).toEqual(["Intro", "Plan"]);
  });
});
