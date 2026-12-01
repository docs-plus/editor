/**
 * The comments UI's pure layout rules (comments design §11.2, §11.3):
 * which surface the margin holds, rail placement with the active card
 * pinned, one marker per line, and the copy helpers of §11.10.
 */
import { describe, expect, it } from "bun:test";

import {
  charactersLeft,
  deleteThreadQuestion,
  refusalCopy,
  threadLabel,
} from "@/components/comments/copy";
import {
  formatCommentTime,
  markerLines,
  placeCards,
  surfaceFor,
} from "@/components/comments/layout";

describe("surfaceFor", () => {
  it("picks the rail from 280 px, markers from 28 px, else highlights", () => {
    expect(surfaceFor(280, 1440)).toBe("rail");
    expect(surfaceFor(279, 1440)).toBe("markers");
    expect(surfaceFor(28, 1440)).toBe("markers");
    expect(surfaceFor(27, 1440)).toBe("highlights");
  });

  it("shows only highlights on phones", () => {
    expect(surfaceFor(400, 639)).toBe("highlights");
    expect(surfaceFor(400, 640)).toBe("rail");
  });
});

describe("placeCards", () => {
  const cards = [
    { id: "a", wanted: 100, height: 60 },
    { id: "b", wanted: 120, height: 40 },
    { id: "c", wanted: 300, height: 50 },
  ];

  it("walks down in document order, 8 px apart", () => {
    expect([...placeCards(cards, null)]).toEqual([
      ["a", 100],
      ["b", 168],
      ["c", 300],
    ]);
  });

  it("pins the active card to its line and walks the cards above it up", () => {
    expect([...placeCards(cards, "b")].sort()).toEqual([
      ["a", 52],
      ["b", 120],
      ["c", 300],
    ]);
  });

  it("pushes the cards below a pinned card down", () => {
    const tight = [...cards.slice(0, 2), { id: "c", wanted: 130, height: 10 }];
    expect(placeCards(tight, "b").get("c")).toBe(168);
  });
});

describe("markerLines", () => {
  it("gives each line one marker, never a count", () => {
    expect(
      markerLines([
        { id: "a", top: 100 },
        { id: "b", top: 103 },
        { id: "c", top: 130 },
      ]),
    ).toEqual([
      { top: 100, ids: ["a", "b"] },
      { top: 130, ids: ["c"] },
    ]);
  });
});

describe("formatCommentTime", () => {
  it("shows the time today and the date before", () => {
    const now = new Date(2026, 10, 30, 15, 0).getTime();
    expect(
      formatCommentTime(new Date(2026, 10, 30, 14, 10).getTime(), now),
    ).toMatch(/2:10|14:10/);
    expect(formatCommentTime(new Date(2026, 10, 3, 9).getTime(), now)).toMatch(
      /Nov 3|3 Nov/,
    );
    expect(formatCommentTime(new Date(2025, 10, 3, 9).getTime(), now)).toMatch(
      /2025/,
    );
  });
});

describe("comments copy (§11.10)", () => {
  it("asks before deleting, with the reply count and the live suffix", () => {
    expect(deleteThreadQuestion(2, false)).toBe(
      "Delete this comment and its 2 replies?",
    );
    expect(deleteThreadQuestion(2, true)).toBe(
      "Delete this comment and its 2 replies? It's deleted for everyone with the link.",
    );
    expect(deleteThreadQuestion(0, false)).toBe("Delete this comment?");
    expect(deleteThreadQuestion(1, false)).toBe(
      "Delete this comment and its reply?",
    );
  });

  it("counts characters left and names threads", () => {
    expect(charactersLeft(212)).toBe("212 characters left");
    expect(charactersLeft(1)).toBe("1 character left");
    expect(threadLabel("Sam", "desktop app", 2)).toBe(
      "Comment by Sam on “desktop app”, 2 replies",
    );
  });

  it("maps every store refusal to its row", () => {
    expect(refusalCopy("threads-full")).toBe(
      "This document has 300 comments, the most it can hold. Delete resolved comments to add more.",
    );
    expect(refusalCopy("replies-full")).toBe(
      "This thread has 100 replies, the most it can hold. Start a new comment.",
    );
    expect(refusalCopy("storage-full")).toBe(
      "Comments in this document are full. Delete resolved comments to add more.",
    );
    expect(refusalCopy("rate")).toBe(
      "You're commenting very fast. Wait a moment and try again.",
    );
    expect(refusalCopy("too-long")).toBe(
      "Comments can be up to 2,000 characters.",
    );
  });
});
