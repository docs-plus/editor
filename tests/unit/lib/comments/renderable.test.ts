/**
 * The comments UI renders only entries it can read (P4.10 review): one
 * malformed value from a peer or an import is left out, never thrown on.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { isRenderableEntry } from "@/lib/comments/renderable";
import { readThreads } from "@/lib/comments/threads";

const ID = "A".repeat(22);
const OTHER = "B".repeat(22);
const au = { id: ID, n: "Ana", k: "#64B5F6" };

describe("isRenderableEntry", () => {
  it("keeps well-formed entries and drops malformed ones", () => {
    expect(isRenderableEntry(`t:${ID}`, { v: 1, q: "x", c: 1, au })).toBe(true);
    expect(isRenderableEntry(`t:${ID}`, { v: 1, q: 5, c: 1, au })).toBe(false);
    expect(
      isRenderableEntry(`m:${ID}:${ID}`, {
        au: { ...au, k: "red;background:url(x)" },
        b: "x",
        c: 1,
      }),
    ).toBe(false);
    expect(isRenderableEntry(`m:${ID}:${ID}`, { au, c: 1, del: true })).toBe(
      true,
    );
    expect(isRenderableEntry(`m:${ID}:${ID}`, { au, c: 1, b: ["x"] })).toBe(
      false,
    );
    expect(isRenderableEntry(`s:${ID}`, { r: "yes", at: 1, by: au })).toBe(
      false,
    );
    expect(isRenderableEntry(`a:${ID}`, { s: "x", e: new Uint8Array() })).toBe(
      false,
    );
    expect(isRenderableEntry("nope", {})).toBe(false);
  });

  it("leaves a thread with a bad head, or a bad message, out of readThreads", () => {
    const map = new Y.Doc().getMap("comments");
    map.set(`t:${ID}`, { v: 1, q: "ok", c: 1, au });
    map.set(`m:${ID}:${ID}`, { au, b: "fine", c: 1 });
    map.set(`m:${ID}:${OTHER}`, { au, b: 42, c: 2 });
    map.set(`t:${OTHER}`, { v: 1, q: null, c: 1, au });
    const threads = readThreads(map, isRenderableEntry);
    expect(threads.map((thread) => thread.tid)).toEqual([ID]);
    expect(threads[0].messages.map((message) => message.mid)).toEqual([ID]);
  });

  it("keeps a newer head, which shows read-only", () => {
    const map = new Y.Doc().getMap("comments");
    map.set(`t:${ID}`, { v: 2, q: "future", c: 1, au, extra: true });
    const [thread] = readThreads(map, isRenderableEntry);
    expect(thread.newer).toBe(true);
  });
});
