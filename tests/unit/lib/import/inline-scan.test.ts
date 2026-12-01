/**
 * The pre-pass's linear scans (review of #359) find what the regexes they
 * replace found: each is checked against its regex on random lines built
 * from the characters that matter, and on the hostile lines that made the
 * regexes quadratic. Clock budgets, so this runs serially (`SERIAL_FILES`).
 */
import { describe, expect, test } from "bun:test";

import {
  codeSpans,
  replaceFootnoteRefs,
  replaceHighlights,
  replaceLocalLinks,
  replaceWikilinks,
} from "@/lib/import/inline-scan";
import { budget } from "@/tests/helpers/time-budget";

// The regexes as they were, as oracles.
const WIKILINK = /(!?)\[\[([^\]\n]+)\]\]/g;
const LOCAL_LINK =
  /(?<![!\\])\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\)/g;
const FOOTNOTE_REF = /\[\^([^\]\s]+)\]/g;
const HIGHLIGHT = /==(?=\S)(.+?)(?<=\S)==/g;

/** Every match, as the replacement callback sees it. */
const mark = (...parts: string[]) => `{${parts.join("|")}}`;

function randomLines(alphabet: string[], count: number, seed = 1): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  return Array.from({ length: count }, () => {
    let line = "";
    const length = next() % 30;
    for (let i = 0; i < length; i += 1)
      line += alphabet[next() % alphabet.length];
    return line;
  });
}

const LINK_CHARS = [
  "[",
  "]",
  "(",
  ")",
  "!",
  "\\",
  "<",
  ">",
  '"',
  " ",
  "a",
  "^",
];

describe("same matches as the regexes", () => {
  test("wikilinks", () => {
    for (const line of randomLines(LINK_CHARS, 20_000, 3))
      expect(replaceWikilinks(line, mark)).toBe(
        line.replace(WIKILINK, (w, b, i) => mark(w, b, i)),
      );
  });

  test("local links", () => {
    for (const line of randomLines(LINK_CHARS, 20_000, 5))
      expect(replaceLocalLinks(line, mark)).toBe(
        line.replace(LOCAL_LINK, (w, l, t) => mark(w, l, t)),
      );
  });

  test("footnote references", () => {
    for (const line of randomLines(LINK_CHARS, 20_000, 7))
      expect(replaceFootnoteRefs(line, mark)).toBe(
        line.replace(FOOTNOTE_REF, (w, id) => mark(w, id)),
      );
  });

  test("highlights", () => {
    const chars = ["=", "=", "a", " ", "\t", " ", "b"];
    for (const line of randomLines(chars, 20_000, 11))
      expect(replaceHighlights(line, mark)).toBe(
        line.replace(HIGHLIGHT, (w, inner) => mark(w, inner)),
      );
  });
});

test("code spans: a run closes at the next run of the same length (CommonMark)", () => {
  const spans = (line: string) =>
    codeSpans(line).map(([a, b]) => line.slice(a, b));
  expect(spans("a `b` c ``d`e`` f")).toEqual(["`b`", "``d`e``"]);
  // A run with no partner of its length stays literal.
  expect(spans("```a`` `b`")).toEqual(["`b`"]);
  expect(spans("no code")).toEqual([]);
});

test("one long hostile line, each in linear time", () => {
  const n = 1024 * 1024;
  const lines: [string, (line: string) => unknown][] = [
    ["[".repeat(n), (l) => replaceWikilinks(l, mark)],
    ["[".repeat(n), (l) => replaceLocalLinks(l, mark)],
    [`[a](${"<".repeat(n)}`, (l) => replaceLocalLinks(l, mark)],
    ["[^".repeat(n / 2), (l) => replaceFootnoteRefs(l, mark)],
    ["==a ".repeat(n / 4), (l) => replaceHighlights(l, mark)],
    ["`".repeat(n), codeSpans],
    [
      Array.from({ length: 1400 }, (_, i) => "`".repeat(i + 1)).join("a"),
      codeSpans,
    ],
  ];
  for (const [line, scan] of lines) {
    const start = performance.now();
    scan(line);
    expect(performance.now() - start).toBeLessThan(budget(250));
  }
});
