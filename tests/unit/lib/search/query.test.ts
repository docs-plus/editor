import { describe, expect, it } from "bun:test";

import {
  compileQuery,
  formatOperator,
  parseQuery,
  pendingOperator,
  takeOperators,
  tokenizeQuery,
} from "@/lib/search/query";

describe("parseQuery (search-linking §3.3)", () => {
  it("reads each operator in the table", () => {
    expect(parseQuery("budget plan")).toEqual({
      text: "budget plan",
      terms: ["budget", "plan"],
      operators: [],
    });
    expect(parseQuery("tag:finance").operators).toEqual([
      { kind: "tag", value: "finance" },
    ]);
    expect(parseQuery('tag:"two words" q4')).toEqual({
      text: "q4",
      terms: ["q4"],
      operators: [{ kind: "tag", value: "two words" }],
    });
    expect(parseQuery('in:Drafts in:"Work/Q4"').operators).toEqual([
      { kind: "in", segments: ["Drafts"] },
      { kind: "in", segments: ["Work", "Q4"] },
    ]);
    expect(parseQuery("in:trash").operators).toEqual([{ kind: "trash" }]);
    expect(parseQuery("IN:Trash").operators).toEqual([{ kind: "trash" }]);
    // Quoted, it is a folder named trash.
    expect(parseQuery('in:"trash"').operators).toEqual([
      { kind: "in", segments: ["trash"] },
    ]);
  });

  it("keeps unknown and empty operators as words", () => {
    expect(parseQuery("foo:bar")).toMatchObject({
      text: "foo:bar",
      operators: [],
    });
    expect(parseQuery("is:live").operators).toEqual([]);
    expect(parseQuery("tag: x").text).toBe("tag: x");
    expect(parseQuery('tag:""').operators).toEqual([]);
    expect(parseQuery("in:/").operators).toEqual([]);
  });

  it("drops quotes around plain words (no phrases in v1)", () => {
    expect(parseQuery('"budget plan"').terms).toEqual(["budget", "plan"]);
  });

  it("takes an unclosed quote to the end", () => {
    expect(parseQuery('tag:"two words').operators).toEqual([
      { kind: "tag", value: "two words" },
    ]);
  });

  it("normalizes operator values like words (§3.2)", () => {
    const query = compileQuery("tag:Café in:كتاب");
    expect(query.accepts(["cafe"], ["کتاب"])).toBe(true);
    expect(query.accepts(["cafe"], [])).toBe(false);
  });

  it("gives each token its offsets", () => {
    expect(tokenizeQuery('a tag:"x y" b')).toEqual([
      { start: 0, end: 1, operator: null },
      { start: 2, end: 11, operator: { kind: "tag", value: "x y" } },
      { start: 12, end: 13, operator: null },
    ]);
  });

  it("formats operators back to what parses to them", () => {
    for (const input of [
      "tag:finance",
      'tag:"two words"',
      'in:"Work/Q4"',
      "in:trash",
      'in:"trash"',
    ]) {
      const [operator] = parseQuery(input).operators;
      expect(parseQuery(formatOperator(operator)).operators).toEqual([
        operator,
      ]);
    }
    expect(formatOperator({ kind: "in", segments: ["Work", "Q4"] })).toBe(
      "in:Work/Q4",
    );
  });
});

describe("compileQuery", () => {
  it("takes operators as they are, for chips: quotes and slashes stay in a name", () => {
    const query = compileQuery({
      ...parseQuery("plan"),
      operators: [
        { kind: "tag", value: '5" screws' },
        { kind: "in", segments: ['My "best" docs', "A/B"] },
      ],
    });
    expect(query.terms).toEqual(["plan"]);
    expect(query.accepts(['5" screws'], ['my "best" docs', "a/b"])).toBe(true);
    // A typed in: path splits on "/"; a chip's segment never does.
    expect(query.accepts(['5" screws'], ['my "best" docs', "a", "b"])).toBe(
      false,
    );
    expect(query.accepts(["5"], ['my "best" docs', "a/b"])).toBe(false);
  });

  it("needs every tag and every folder", () => {
    const query = compileQuery("tag:a tag:b in:work/q4 plan");
    expect(query.terms).toEqual(["plan"]);
    expect(query.narrowed).toBe(true);
    expect(query.includeTrash).toBe(false);
    expect(query.accepts(["a", "b"], ["work", "q4", "travel"])).toBe(true);
    expect(query.accepts(["a"], ["work", "q4"])).toBe(false);
    // The path must hold the folders in order, next to each other.
    expect(query.accepts(["a", "b"], ["work", "x", "q4"])).toBe(false);
  });

  it("is not narrowed by words or in:trash", () => {
    const query = compileQuery("plan in:trash");
    expect(query.narrowed).toBe(false);
    expect(query.includeTrash).toBe(true);
    expect(query.accepts([], [])).toBe(true);
  });
});

/** A small seeded generator, so a failure replays. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("query property test", () => {
  it("never throws on 50,000 random strings", () => {
    const next = random(20261201);
    const pieces = [
      "tag:",
      "in:",
      "trash",
      '"',
      ":",
      " ",
      "(",
      ")",
      "/",
      "‏",
      "‎",
      "‌",
      "ب",
      "é",
      "Q4",
      "-",
      "\\",
      "۱",
      "😀",
      "́",
    ];
    for (let run = 0; run < 50_000; run++) {
      let input = "";
      const length = Math.floor(next() * 12);
      for (let at = 0; at < length; at++) {
        input +=
          next() < 0.8
            ? pieces[Math.floor(next() * pieces.length)]
            : String.fromCharCode(Math.floor(next() * 0xffff));
      }
      const parsed = parseQuery(input);
      const query = compileQuery(parsed);
      query.accepts(["a"], ["b", "c"]);
      for (const operator of parsed.operators) {
        expect(parseQuery(formatOperator(operator)).operators).toHaveLength(1);
      }
    }
  });
});

describe("takeOperators and pendingOperator (chips, §3.6)", () => {
  it("moves finished operators out of the text", () => {
    expect(takeOperators("tag:finance ")).toEqual({
      operators: [{ kind: "tag", value: "finance" }],
      text: "",
    });
    expect(takeOperators('q4 in:"Work/Q4" plan')).toEqual({
      operators: [{ kind: "in", segments: ["Work", "Q4"] }],
      text: "q4 plan",
    });
    // Still being typed: it stays.
    expect(takeOperators("plan tag:fin")).toEqual({
      operators: [],
      text: "plan tag:fin",
    });
    expect(takeOperators("foo:bar ").operators).toEqual([]);
    // A word right after a closing quote stays.
    expect(takeOperators('tag:"a"b c')).toEqual({
      operators: [{ kind: "tag", value: "a" }],
      text: "b c",
    });
  });

  it("finds the operator being typed at the end", () => {
    expect(pendingOperator("plan tag:fi")).toEqual({
      kind: "tag",
      prefix: "fi",
      start: 5,
    });
    expect(pendingOperator('in:"Wor')).toEqual({
      kind: "in",
      prefix: "Wor",
      start: 0,
    });
    expect(pendingOperator("tag:")).toEqual({
      kind: "tag",
      prefix: "",
      start: 0,
    });
    expect(pendingOperator("tag:fin ")).toBeNull();
    expect(pendingOperator("hashtag:x")).toBeNull();
  });
});
