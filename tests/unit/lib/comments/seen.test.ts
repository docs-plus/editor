/**
 * The New dot's rules (comments design §11.9): a message by someone else
 * that the stored `seen_sv` doesn't cover makes its thread New, until it
 * is seen; a later reply makes it New again; what was still New when the
 * document was left stays New on the next open.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import {
  createSeenTracker,
  parseSeenRecord,
  type SeenRecord,
  stateVectorOf,
} from "@/lib/comments/seen";
import { readThreads } from "@/lib/comments/threads";

import {
  createHarnessClient,
  testAuthor,
} from "../../../helpers/comment-harness";

const ME = "M".repeat(22);
const THEM = "T".repeat(22);

/** Two devices on one document, kept in sync. */
function pair() {
  const mine = createHarnessClient({ author: testAuthor(ME) });
  const theirs = createHarnessClient({
    doc: new Y.Doc(),
    author: testAuthor(THEM),
  });
  const sync = () => {
    Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc));
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc));
  };
  sync();
  theirs.reload();
  return { mine, theirs, sync };
}

const threadsOf = (client: ReturnType<typeof createHarnessClient>) =>
  readThreads(client.store.map);

describe("the New dot", () => {
  it("matches Yjs's own state vector", () => {
    const { mine } = pair();
    mine.createThread({ from: 14, to: 18 });
    const decoded = Y.decodeStateVector(Y.encodeStateVector(mine.doc));
    expect(stateVectorOf(mine.doc)).toEqual(
      Object.fromEntries([...decoded].map(([c, k]) => [String(c), k])),
    );
  });

  it("marks others' new threads and replies, never mine", () => {
    const { mine, theirs, sync } = pair();
    const own = mine.createThread({ from: 14, to: 18 }, "Mine");
    sync();
    const tracker = createSeenTracker(mine.store.map, ME, null);
    expect(tracker.fresh(threadsOf(mine)).size).toBe(0);

    const other = theirs.createThread({ from: 19, to: 24 }, "Theirs");
    sync();
    expect([...tracker.fresh(threadsOf(mine))]).toEqual([other as string]);

    // Their reply on my thread makes mine New too.
    theirs.store.reply(own as string, "A reply");
    sync();
    expect(tracker.fresh(threadsOf(mine))).toEqual(
      new Set([own as string, other as string]),
    );

    // My own reply never does.
    const seenOwn = threadsOf(mine).find((t) => t.tid === own);
    if (seenOwn) tracker.markSeen(seenOwn);
    mine.store.reply(own as string, "Thanks");
    expect([...tracker.fresh(threadsOf(mine))]).toEqual([other as string]);
  });

  it("clears a seen thread until another reply arrives", () => {
    const { mine, theirs, sync } = pair();
    const tracker = createSeenTracker(mine.store.map, ME, null);
    const tid = theirs.createThread({ from: 14, to: 18 }) as string;
    sync();
    const thread = threadsOf(mine)[0];
    tracker.markSeen(thread);
    expect(tracker.fresh(threadsOf(mine)).size).toBe(0);
    theirs.store.reply(tid, "One more thing");
    sync();
    expect([...tracker.fresh(threadsOf(mine))]).toEqual([tid]);
  });

  it("keeps unread threads New across a reopen, and seen ones not", () => {
    const { mine, theirs, sync } = pair();
    const first = createSeenTracker(mine.store.map, ME, null);
    const read = theirs.createThread({ from: 14, to: 18 }) as string;
    const unread = theirs.createThread({ from: 19, to: 24 }) as string;
    sync();
    const readThread = threadsOf(mine).find((t) => t.tid === read);
    if (readThread) first.markSeen(readThread);
    const stored: SeenRecord = JSON.parse(
      JSON.stringify(first.record(threadsOf(mine))),
    );
    expect(stored.pending).toEqual([unread]);

    const reopened = createSeenTracker(
      mine.store.map,
      ME,
      parseSeenRecord(stored),
    );
    expect([...reopened.fresh(threadsOf(mine))]).toEqual([unread]);
  });

  it("refuses a stored record of the wrong shape", () => {
    expect(parseSeenRecord(null)).toBeNull();
    expect(parseSeenRecord({ sv: { x: 1 }, pending: [] })).toBeNull();
    expect(parseSeenRecord({ sv: { 1: -1 }, pending: [] })).toBeNull();
    expect(parseSeenRecord({ sv: {}, pending: "no" })).toBeNull();
    expect(
      parseSeenRecord({ sv: { 12: 3 }, pending: ["short", "Q".repeat(22)] }),
    ).toEqual({ sv: { 12: 3 }, pending: ["Q".repeat(22)] });
  });
});
