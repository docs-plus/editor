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
} from "@/lib/comments/bring-back";
import { checkEntry } from "@/lib/comments/entry-check";
import { CLIENT_LIMITS } from "@/lib/comments/limits";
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
