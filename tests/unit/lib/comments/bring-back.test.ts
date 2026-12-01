/**
 * "Also bring back deleted comments" (comments design C8): only adds keys
 * the version has and the document lacks, never overwrites, never leaves
 * an orphan, keeps the caps, and what it writes passes the validator's
 * per-entry check.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import {
  bringBackComments,
  deletedCommentCount,
  missingComments,
  planBringBack,
} from "@/lib/comments/bring-back";
import { checkEntry } from "@/lib/comments/entry-check";
import { CLIENT_LIMITS, SERVER_RATES } from "@/lib/comments/limits";
import { COMMENT_ORIGIN, messageKey, statusKey } from "@/lib/comments/model";

import { createHarnessClient } from "../../../helpers/comment-harness";

/** The document as a version stores it. */
function versionOf(doc: Y.Doc): Y.Map<unknown> {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy.getMap("comments");
}

describe("bring back deleted comments", () => {
  it("finds the deleted thread and reply, and re-sets only those", () => {
    const client = createHarnessClient();
    const kept = client.createThread({ from: 14, to: 18 }, "Kept") as string;
    const gone = client.createThread({ from: 19, to: 24 }, "Gone") as string;
    const reply = client.store.reply(kept, "A reply");
    if (!reply.ok) throw new Error("no reply");
    const version = versionOf(client.doc);

    // Since the version: a thread deleted, a reply deleted (a marker
    // overwrites it), and a new resolve.
    client.store.deleteThread(gone);
    client.store.deleteMessage(kept, reply.mid);
    client.store.setResolved(kept, true);
    const now = client.store.map;

    const missing = missingComments(version, now);
    expect([...missing.keys()].every((key) => key.includes(gone))).toBe(true);
    expect(deletedCommentCount(missing)).toBe(1);
    // The marker and the resolve stay: it only adds.
    expect(missing.has(messageKey(kept, reply.mid))).toBe(false);
    expect(missing.has(statusKey(kept))).toBe(false);

    let added: string[] | "over_cap" = [];
    client.doc.transact(() => {
      added = bringBackComments(now as Y.Map<unknown>, missing);
    }, COMMENT_ORIGIN);
    expect(added).toEqual([...missing.keys()]);
    expect(now.has(`t:${gone}`)).toBe(true);
    for (const key of added as string[])
      expect(
        checkEntry(key, now.get(key), {
          limits: CLIENT_LIMITS,
          now: Date.now(),
        }),
      ).toBeNull();
    expect((now.get(messageKey(kept, reply.mid)) as { del?: true }).del).toBe(
      true,
    );
  });

  it("never brings back an orphan or an invalid entry", () => {
    const version = new Y.Doc().getMap("comments");
    const tid = "A".repeat(22);
    // A reply whose head is in neither the version nor the document.
    version.set(messageKey(tid, "B".repeat(22)), {
      au: { id: "C".repeat(22), n: "Ana", k: "#E57373" },
      b: "Orphan",
      c: Date.UTC(2026, 10, 1),
    });
    version.set("t:not-an-id", { q: "x" });
    expect(missingComments(version, new Y.Doc().getMap("comments")).size).toBe(
      0,
    );
  });

  it("sets nothing when the result would pass a cap", () => {
    const client = createHarnessClient();
    const tid = client.createThread({ from: 14, to: 18 }, "One") as string;
    const version = versionOf(client.doc);
    client.store.deleteThread(tid);
    const missing = missingComments(version, client.store.map);
    const before = client.store.map.size;
    const result = bringBackComments(
      client.store.map as Y.Map<unknown>,
      missing,
      { ...CLIENT_LIMITS, threads: 0 },
    );
    expect(result).toBe("over_cap");
    expect(client.store.map.size).toBe(before);
  });
});

describe("who may bring back what (§7.4, #372 review)", () => {
  const head = (id: string, c: number) => ({
    v: 1,
    q: "q",
    c,
    au: { id, n: "N", k: "#E57373" },
  });
  const message = (id: string, c: number) => ({
    au: { id, n: "N", k: "#E57373" },
    b: "b",
    c,
  });
  const ME = "M".repeat(22);
  const THEM = "T".repeat(22);
  const tid = (n: number) => String(n).padStart(22, "x");
  function missingOf(count: number, author: (i: number) => string) {
    const missing = new Map<string, unknown>();
    for (let i = 0; i < count; i++) {
      const c = Date.UTC(2026, 10, 1) + i;
      missing.set(`t:${tid(i)}`, head(author(i), c));
      missing.set(messageKey(tid(i), tid(i)), message(author(i), c));
    }
    return missing;
  }

  it("brings back your own threads, others' only for the sharer", () => {
    const missing = missingOf(4, (i) => (i % 2 ? THEM : ME));
    const now = new Map<string, unknown>();
    const mine = planBringBack(missing, now, {
      myId: ME,
      manageAll: false,
      live: false,
    });
    expect(mine.others).toBe(2);
    expect(deletedCommentCount(mine.keys)).toBe(2);
    const sharer = planBringBack(missing, now, {
      myId: ME,
      manageAll: true,
      live: false,
    });
    expect(sharer.others).toBe(0);
    expect(deletedCommentCount(sharer.keys)).toBe(4);
  });

  it("on a live share, stays within the server's rates, newest first", () => {
    const missing = missingOf(SERVER_RATES.threads + 3, () => ME);
    const who = { myId: ME, manageAll: true };
    const local = planBringBack(missing, new Map(), { ...who, live: false });
    expect(local.overRate).toBe(0);
    const live = planBringBack(missing, new Map(), { ...who, live: true });
    expect(live.overRate).toBe(3);
    const heads = [...live.keys.keys()].filter((k) => k.startsWith("t:"));
    expect(heads).toHaveLength(SERVER_RATES.threads);
    // The newest threads came back; the 3 oldest stay deleted.
    expect(heads).not.toContain(`t:${tid(0)}`);
    expect(heads).toContain(`t:${tid(SERVER_RATES.threads + 2)}`);
  });

  it("brings back a thread longer than a minute's worth in part, opening first", () => {
    const missing = new Map<string, unknown>();
    const c = Date.UTC(2026, 10, 1);
    missing.set(`t:${tid(1)}`, head(ME, c));
    missing.set(messageKey(tid(1), tid(1)), message(ME, c));
    for (let i = 0; i < SERVER_RATES.messages + 5; i++)
      missing.set(messageKey(tid(1), tid(100 + i)), message(ME, c + 1 + i));
    const live = planBringBack(missing, new Map(), {
      myId: ME,
      manageAll: true,
      live: true,
    });
    expect(live.partial).toBe(1);
    expect(live.overRate).toBe(0);
    const messages = [...live.keys.keys()].filter((k) => k.startsWith("m:"));
    expect(messages).toHaveLength(SERVER_RATES.messages);
    expect(live.keys.has(`t:${tid(1)}`)).toBe(true);
    expect(live.keys.has(messageKey(tid(1), tid(1)))).toBe(true);
    // The newest replies, not the oldest.
    expect(
      live.keys.has(messageKey(tid(1), tid(100 + SERVER_RATES.messages + 4))),
    ).toBe(true);
    expect(live.keys.has(messageKey(tid(1), tid(100)))).toBe(false);
  });

  it("drops a reply whose head went away since the plan", () => {
    const map = new Y.Doc().getMap("comments");
    const missing = new Map<string, unknown>([
      [messageKey(tid(1), tid(2)), message(ME, Date.UTC(2026, 10, 1))],
    ]);
    expect(bringBackComments(map, missing)).toEqual([]);
  });
});
