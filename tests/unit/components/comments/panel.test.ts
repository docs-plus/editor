/**
 * The Comments panel's lists (comments design §11.6) and Hide Comments'
 * per-window slot (preferences design C14).
 */
import { afterEach, describe, expect, it } from "bun:test";

import { panelThreads } from "@/components/comments/comments-panel";
import { readHidden, writeHidden } from "@/components/comments/hidden";
import { stepFrom } from "@/components/comments/layout";
import type { Thread } from "@/lib/comments/threads";

const author = { id: "A".repeat(22), n: "Ana", k: "#64B5F6" as const };

function thread(
  tid: string,
  c: number,
  opts: { r?: boolean; last?: number } = {},
): Thread {
  return {
    tid,
    head: { v: 1, q: tid, c, au: author },
    anchors: null,
    status: opts.r ? { r: true, at: c + 1, by: author } : null,
    messages: [
      { mid: tid, au: author, b: "x", c },
      ...(opts.last
        ? [{ mid: `${tid}r`, au: author, b: "y", c: opts.last }]
        : []),
    ],
    newer: false,
  };
}

describe("panelThreads", () => {
  const threads = [
    thread("a", 1),
    thread("b", 2, { last: 10 }),
    thread("c", 3),
    thread("d", 4, { r: true }),
    thread("e", 5, { r: true, last: 20 }),
  ];
  // "c" sits before "a" in the document; "b" is Detached.
  const order = ["c", "a"];
  const detached = new Set(["b"]);

  it("lists open threads in document order, then Detached ones", () => {
    expect(
      panelThreads(threads, order, detached, "open", "document").map(
        (t) => t.tid,
      ),
    ).toEqual(["c", "a", "b"]);
  });

  it("sorts by the latest message for Newest", () => {
    expect(
      panelThreads(threads, order, detached, "open", "newest").map(
        (t) => t.tid,
      ),
    ).toEqual(["b", "c", "a"]);
    expect(
      panelThreads(threads, order, detached, "resolved", "newest").map(
        (t) => t.tid,
      ),
    ).toEqual(["e", "d"]);
  });

  it("lists resolved threads in creation order", () => {
    expect(
      panelThreads(threads, order, detached, "resolved", "document").map(
        (t) => t.tid,
      ),
    ).toEqual(["d", "e"]);
  });
});

describe("Hide Comments", () => {
  afterEach(() => sessionStorage.clear());

  it("is remembered per window in tinydocy-window", () => {
    expect(readHidden()).toBe(false);
    writeHidden(true);
    expect(JSON.parse(sessionStorage.getItem("tinydocy-window") ?? "")).toEqual(
      {
        v: 1,
        hideComments: true,
      },
    );
    expect(readHidden()).toBe(true);
    writeHidden(false);
    expect(readHidden()).toBe(false);
    expect(JSON.parse(sessionStorage.getItem("tinydocy-window") ?? "")).toEqual(
      {
        v: 1,
      },
    );
  });

  it("ignores a slot it can't read", () => {
    sessionStorage.setItem("tinydocy-window", "{nope");
    expect(readHidden()).toBe(false);
    sessionStorage.setItem(
      "tinydocy-window",
      JSON.stringify({ v: 2, hideComments: true }),
    );
    expect(readHidden()).toBe(false);
  });
});

describe("Next and Previous comment", () => {
  const ranges = new Map([
    ["a", { from: 10, to: 15 }],
    ["b", { from: 30, to: 35 }],
    ["c", { from: 50, to: 55 }],
  ]);
  const order = ["a", "b", "c"];

  it("moves to the next thread's start after the caret, wrapping", () => {
    expect(stepFrom(order, ranges, 0, 1)).toBe("a");
    expect(stepFrom(order, ranges, 10, 1)).toBe("b");
    expect(stepFrom(order, ranges, 60, 1)).toBe("a");
  });

  it("visits threads that share a start, by their place in the order", () => {
    const shared = new Map([
      ["a", { from: 10, to: 15 }],
      ["b", { from: 10, to: 20 }],
      ["c", { from: 50, to: 55 }],
    ]);
    expect(stepFrom(["a", "b", "c"], shared, 10, 1, "a")).toBe("b");
    expect(stepFrom(["a", "b", "c"], shared, 10, 1, "b")).toBe("c");
    expect(stepFrom(["a", "b", "c"], shared, 10, -1, "b")).toBe("a");
    // The caret elsewhere: by position, as before.
    expect(stepFrom(["a", "b", "c"], shared, 30, 1, "a")).toBe("c");
  });

  it("moves to the previous one before the caret, wrapping", () => {
    expect(stepFrom(order, ranges, 40, -1)).toBe("b");
    expect(stepFrom(order, ranges, 30, -1)).toBe("a");
    expect(stepFrom(order, ranges, 5, -1)).toBe("c");
    expect(stepFrom([], ranges, 5, -1)).toBeNull();
  });
});
