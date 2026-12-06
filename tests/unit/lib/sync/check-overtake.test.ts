import { describe, expect, it } from "bun:test";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { EMPTY_UPDATE_BYTES } from "@/lib/security/hocus-document-guard";
import {
  CheckOvertake,
  EMPTY_UPDATE,
  frameKind,
  queuedAnswers,
} from "@/lib/sync/check-overtake";
import { encodeSyncCheck, syncCheckNonce } from "@/lib/sync/sync-check";

const NAME = "doc";

/** A frame for `name`: a sync message (`step`), or a stateless payload. */
function frame(
  what: { step: number } | { stateless: string } | { type: number },
  name = NAME,
): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, name);
  if ("step" in what) {
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, what.step);
    encoding.writeVarUint8Array(encoder, EMPTY_UPDATE);
  } else if ("stateless" in what) {
    encoding.writeVarUint(encoder, 5);
    encoding.writeVarString(encoder, what.stateless);
  } else encoding.writeVarUint(encoder, what.type);
  return encoding.toUint8Array(encoder);
}

const encoderOf = (bytes: Uint8Array) => {
  const encoder = encoding.createEncoder();
  encoding.writeUint8Array(encoder, bytes);
  return { encoder };
};

const STEP_1 = frame({ step: 0 });
const STEP_2 = frame({ step: 1 });
const UPDATE = frame({ step: 2 });
const CHECK = frame({ stateless: encodeSyncCheck(syncCheckNonce()) });

describe("frameKind (#464)", () => {
  it("tells what the server acknowledges, echoes or leaves unanswered", () => {
    expect(frameKind(STEP_2, NAME)).toBe("answered");
    expect(frameKind(UPDATE, NAME)).toBe("answered");
    expect(frameKind(STEP_1, NAME)).toBe("other");
    expect(frameKind(CHECK, NAME)).toBe("check");
    expect(frameKind(frame({ stateless: "hello" }), NAME)).toBe("other");
    for (const type of [1, 2, 3, 7]) // awareness, auth, query, close
      expect(frameKind(frame({ type }), NAME)).toBe("other");
  });

  it("skips another document's frames, and counts one it can't read as answered", () => {
    expect(frameKind(frame({ step: 2 }, "other"), NAME)).toBeNull();
    expect(frameKind(new Uint8Array([3, 100, 111, 99]), NAME)).toBe("answered");
  });
});

describe("queuedAnswers (#464)", () => {
  it("counts the queued frames the server will acknowledge", () => {
    const awareness = frame({ type: 1 });
    const other = frame({ step: 2 }, "other");
    expect(queuedAnswers([UPDATE, awareness, UPDATE, other], NAME)).toBe(2);
    expect(queuedAnswers([], NAME)).toBe(0);
  });

  it("is unknown for a queue it can't read, or one holding a check", () => {
    expect(queuedAnswers(undefined, NAME)).toBeNull();
    expect(queuedAnswers(["text"], NAME)).toBeNull();
    // It would count against the new connection's rate limit for checks.
    expect(queuedAnswers([UPDATE, CHECK], NAME)).toBeNull();
  });
});

describe("EMPTY_UPDATE (#464)", () => {
  it("is an update the guard lets through before any check", () => {
    expect(EMPTY_UPDATE.byteLength).toBeLessThanOrEqual(EMPTY_UPDATE_BYTES);
    expect(Y.decodeUpdate(EMPTY_UPDATE)).toEqual({
      structs: [],
      ds: expect.anything(),
    });
  });
});

describe("CheckOvertake (#464)", () => {
  /** A session attached before its socket opened, and that socket. */
  const opened = (queued: number | null = 0) => {
    const socket = {};
    const overtake = new CheckOvertake();
    overtake.awaitSocket();
    overtake.opened(socket, () => queued, true);
    return Object.assign(overtake, { home: socket });
  };

  it("an acknowledgement before the echo of a frame sent after the check: overtaken", () => {
    const overtake = opened();
    overtake.sent(encoderOf(UPDATE), NAME);
    overtake.replying();
    expect(overtake.watch("n")).toBe(true);
    overtake.sent(encoderOf(UPDATE), NAME);
    // The two frames sent before the check, then the one after it.
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(true);
  });

  it("the echo first: never overtaken", () => {
    const overtake = opened();
    overtake.replying();
    overtake.watch("n");
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
    overtake.stop(); // the echo
    expect(overtake.acknowledged()).toBe(false);
  });

  it("counts only frames that get an acknowledgement", () => {
    const overtake = opened();
    for (const bytes of [STEP_1, CHECK, frame({ type: 1 })])
      overtake.sent(encoderOf(bytes), NAME);
    // A reply's own encoder is empty: counted as the server's step arrives.
    overtake.sent({ encoder: encoding.createEncoder() }, NAME);
    overtake.watch("n");
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(true);
  });

  it("frames queued before the open count ahead of the check", () => {
    const overtake = opened(2);
    overtake.watch("n");
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(true);
  });

  it("a re-attach on the same socket keeps the count; a new socket starts from its queue", () => {
    const overtake = opened();
    overtake.sent(encoderOf(UPDATE), NAME);
    overtake.opened(overtake.home, () => 0, true);
    overtake.watch("n");
    overtake.sent(encoderOf(UPDATE), NAME);
    // The old connection's acknowledgement, then the new one's.
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(true);
    overtake.sent(encoderOf(UPDATE), NAME);
    // The socket closed while the session was attached.
    overtake.awaitSocket();
    overtake.opened({}, () => 0, true);
    overtake.watch("m");
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(true);
  });

  it("an open ends the watch", () => {
    const overtake = opened();
    overtake.watch("n");
    overtake.opened(overtake.home, () => 0, true);
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
  });

  it("more acknowledgements than frames: the count stops for that socket", () => {
    const overtake = opened();
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.watch("n")).toBe(false);
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
    overtake.awaitSocket();
    overtake.opened({}, () => 0, true);
    expect(overtake.watch("n")).toBe(true);
  });

  it("a session that joins a socket already open doesn't count on it (#494 review)", () => {
    // An earlier session of the document may still be owed acknowledgements
    // there, and the provider hands them to whichever session holds the name.
    const joined = new CheckOvertake();
    const live = {};
    joined.opened(live, () => 0, false);
    expect(joined.watch("n")).toBe(false);
    // Detached and attached again on it: still unknown.
    joined.opened(live, () => 0, false);
    expect(joined.watch("n")).toBe(false);
    // Once that socket closes while it is attached, the next one counts.
    joined.awaitSocket();
    joined.opened({}, () => 0, true);
    expect(joined.watch("n")).toBe(true);
  });

  it("set up before the socket opened, but attached after: doesn't count on it (#494 re-check)", () => {
    // The `open` came from `attach()` on a socket already open: an earlier
    // provider of the document may have been attached there meanwhile.
    const late = new CheckOvertake();
    late.awaitSocket();
    late.opened({}, () => 0, false);
    expect(late.watch("n")).toBe(false);
  });

  it("watches nothing without a socket or a readable queue", () => {
    const none = new CheckOvertake();
    none.awaitSocket();
    none.opened(undefined, () => 0, true);
    expect(none.watch("n")).toBe(false);
    expect(opened(null).watch("n")).toBe(false);
  });
});
