import { describe, expect, it } from "bun:test";

import { operatorSuggestions } from "@/components/library/quick-open";
import {
  quickOpenQuery,
  searchDocuments,
} from "@/lib/library/quick-open-search";
import type {
  DocumentEntry,
  FolderEntry,
  TagEntry,
} from "@/lib/platform/document-index";
import type { QueryOperator } from "@/lib/search/query";

import { budget } from "../../../helpers/time-budget";

const folders: FolderEntry[] = [
  { id: "w", name: "Work", parentId: null, createdAt: 0 },
  { id: "q", name: "Q4 Café", parentId: "w", createdAt: 0 },
];
const doc = (
  id: string,
  title: string,
  extra: Partial<DocumentEntry> = {},
): DocumentEntry => ({ id, title, createdAt: 0, ...extra });

const items = [
  doc("plan", "Q4 plan", { folderId: "q", openedAt: 10 }),
  doc("retro", "Q4 retro notes", { openedAt: 30 }),
  doc("explain", "Explanation", { openedAt: 50 }),
  doc("budget", "Budget", { folderId: "q" }),
  doc("fa", "گزارش كتاب ۱۴۰۳"),
  doc("old", "Old notes", { openedAt: 5 }),
];

const ids = (query: string, limit?: number) =>
  searchDocuments({ items, folders }, query, { limit }).map((r) => r.id);

describe("searchDocuments (UX §4.3, D24)", () => {
  it("lists the most recently opened for an empty query", () => {
    expect(ids("", 3)).toEqual(["explain", "retro", "plan"]);
  });

  it("puts word-prefix title matches before substrings", () => {
    expect(ids("plan")).toEqual(["plan", "explain"]);
  });

  it("ties go to the most recently opened", () => {
    expect(ids("q4")).toEqual(["retro", "plan", "budget"]);
  });

  it("matches folder names after titles, accents and case ignored", () => {
    // "budget" matches only by its folder; "plan" by title and folder.
    expect(ids("cafe")).toEqual(["plan", "budget"]);
  });

  it("needs every term, in the title or the folder path", () => {
    expect(ids("work budget")).toEqual(["budget"]);
    expect(ids("q4 notes")).toEqual(["retro"]);
    expect(ids("budget zebra")).toEqual([]);
  });

  it("folds Arabic letters and digits", () => {
    expect(ids("كتاب")).toEqual(["fa"]);
    expect(ids("1403")).toEqual(["fa"]);
    expect(ids("گزارش ١٤٠٣")).toEqual(["fa"]);
  });

  it("returns highlight ranges in the original title and the folder path", () => {
    const [plan] = searchDocuments({ items, folders }, "cafe pla");
    expect(plan.title).toBe("Q4 plan");
    expect(plan.titleRanges).toEqual([[3, 6]]);
    expect(plan.path).toEqual(["Work", "Q4 Café"]);
    expect(plan.matchedFolder).toBe(true);
    expect(plan.pathRanges).toEqual([[], [[3, 7]]]);
  });

  it("shows Untitled for a blank title", () => {
    const result = searchDocuments(
      { items: [doc("x", "  ")], folders: [] },
      "untitled",
    );
    expect(result.map((r) => r.title)).toEqual(["Untitled"]);
  });
});

describe("searchDocuments: tags, operators and Trash (search-linking §3.3, §8)", () => {
  const tags: TagEntry[] = [
    { id: "fin", name: "Finance", color: null },
    { id: "two", name: "two words", color: null },
  ];
  const library = {
    items: [
      doc("plan", "Q4 plan", {
        folderId: "q",
        tagIds: ["fin"],
        openedAt: 10,
        modifiedAt: 100,
      }),
      doc("budget", "Budget", { tagIds: ["fin", "two"], modifiedAt: 300 }),
      doc("menu", "Menu", { folderId: "w", modifiedAt: 200 }),
    ],
    folders,
    tags,
    trashed: [doc("gone", "Old plan", { tagIds: ["fin"], modifiedAt: 400 })],
  };
  const search = (query: string) => searchDocuments(library, query);
  const found = (query: string) => search(query).map((result) => result.id);

  it("matches tag names after titles, and shows the matching tag", () => {
    expect(found("financ")).toEqual(["plan", "budget"]);
    const [plan] = search("fin");
    expect(plan.tag).toEqual({ name: "Finance", ranges: [[0, 3]] });
    expect(plan.matchedFolder).toBe(false);
    expect(search("plan")[0].tag).toBeNull();
  });

  it("narrows by tag: and in:", () => {
    expect(found("tag:finance")).toEqual(["budget", "plan"]);
    expect(found('tag:"two words"')).toEqual(["budget"]);
    expect(found("tag:fin")).toEqual([]);
    expect(found("in:work")).toEqual(["menu", "plan"]);
    expect(found('in:"Work/Q4 Cafe" plan')).toEqual(["plan"]);
    expect(found("tag:finance in:work")).toEqual(["plan"]);
  });

  it("lists operators alone newest-modified first (§8 Only filters)", () => {
    expect(found("tag:finance")).toEqual(["budget", "plan"]);
    expect(found("in:work")).toEqual(["menu", "plan"]);
  });

  it("joins Trash with in:trash, marking those rows", () => {
    expect(found("in:trash plan")).toEqual(["plan", "gone"]);
    expect(search("in:trash plan").map((result) => result.inTrash)).toEqual([
      false,
      true,
    ]);
    expect(found("in:trash tag:finance")).toEqual(["gone", "budget", "plan"]);
  });

  it("shows a trashed document only when nothing else matches", () => {
    expect(found("old")).toEqual(["gone"]);
    expect(search("old")[0].inTrash).toBe(true);
    expect(found("plan")).toEqual(["plan"]);
    // Operators alone never reach into the Trash.
    expect(found("tag:two in:nowhere")).toEqual([]);
  });

  it("keeps the recent list for an empty query", () => {
    expect(found("")).toEqual(["plan"]);
  });
});

describe("searchDocuments with chips (§3.6)", () => {
  const library = {
    items: [
      doc("screws", "Hardware list", { tagIds: ["quote"], folderId: "ab" }),
      doc("five", "Five", { tagIds: ["five"] }),
    ],
    folders: [
      { id: "ab", name: "A/B tests", parentId: null, createdAt: 0 },
      { id: "best", name: 'My "best" docs', parentId: null, createdAt: 0 },
    ],
    tags: [
      { id: "quote", name: '5" screws', color: null },
      { id: "five", name: "5", color: null },
    ],
  };
  const withChips = (words: string, operators: QueryOperator[]) =>
    searchDocuments(library, quickOpenQuery(operators, words)).map(
      (result) => result.id,
    );

  it("builds the query from chips as they are, never re-parsed", () => {
    const tag: QueryOperator = { kind: "tag", value: '5" screws' };
    const folder: QueryOperator = { kind: "in", segments: ["A/B tests"] };
    const query = quickOpenQuery([tag, folder], "plan tag:fin");
    expect(query.operators[0]).toBe(tag);
    expect(query.operators[1]).toBe(folder);
    expect(query.operators[2]).toEqual({ kind: "tag", value: "fin" });
    expect(query.terms).toEqual(["plan"]);
  });

  it("keeps a chip's tag or folder name whole, quotes and slashes included", () => {
    expect(withChips("", [{ kind: "tag", value: '5" screws' }])).toEqual([
      "screws",
    ]);
    expect(withChips("", [{ kind: "in", segments: ["A/B tests"] }])).toEqual([
      "screws",
    ]);
    expect(withChips("list", [{ kind: "tag", value: '5" screws' }])).toEqual([
      "screws",
    ]);
  });

  it("suggests folders as their names, never split on /", () => {
    const [ab] = operatorSuggestions(library, {
      kind: "in",
      prefix: "a/b",
      start: 0,
    });
    expect(ab).toEqual({
      operator: { kind: "in", segments: ["A/B tests"] },
      label: "A/B tests",
    });
    const [best] = operatorSuggestions(library, {
      kind: "in",
      prefix: "my",
      start: 0,
    });
    expect(best.operator).toEqual({ kind: "in", segments: ['My "best" docs'] });
  });
});

describe("searchDocuments speed (§3.5)", () => {
  it("answers 10,000 documents within a keystroke", () => {
    const many: DocumentEntry[] = [];
    for (let n = 0; n < 10_000; n++) {
      many.push(
        doc(`d${n}`, `Report ${n} ${n % 7 === 0 ? "budget" : "notes"}`, {
          folderId: n % 2 ? "q" : "w",
          tagIds: n % 3 ? ["fin"] : [],
          modifiedAt: n,
        }),
      );
    }
    const library = {
      items: many,
      folders,
      tags: [{ id: "fin", name: "Finance", color: null }],
    };
    searchDocuments(library, "warm");
    const times: number[] = [];
    for (const query of ["bud", "budget rep", "tag:finance cafe", "zz"]) {
      const start = performance.now();
      searchDocuments(library, query);
      times.push(performance.now() - start);
    }
    // §3.5: ≤ 16 ms per keystroke; the median, so one GC pause can't fail it.
    expect(times.sort((a, b) => a - b)[1]).toBeLessThan(budget(16));
  });
});
