import { describe, expect, it } from "bun:test";

import * as encoding from "lib0/encoding";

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

describe("CheckOvertake (#464)", () => {
  const socket = {};
  const opened = (queued: number | null = 0) => {
    const overtake = new CheckOvertake();
    overtake.opened(socket, () => queued);
    return overtake;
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
    overtake.opened(socket, () => 0);
    overtake.watch("n");
    overtake.sent(encoderOf(UPDATE), NAME);
    // The old connection's acknowledgement, then the new one's.
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.acknowledged()).toBe(true);
    overtake.sent(encoderOf(UPDATE), NAME);
    overtake.opened({}, () => 0);
    overtake.watch("m");
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(true);
  });

  it("an open ends the watch", () => {
    const overtake = opened();
    overtake.watch("n");
    overtake.opened(socket, () => 0);
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
  });

  it("more acknowledgements than frames: the count stops for that socket", () => {
    const overtake = opened();
    expect(overtake.acknowledged()).toBe(false);
    expect(overtake.watch("n")).toBe(false);
    overtake.sent(encoderOf(UPDATE), NAME);
    expect(overtake.acknowledged()).toBe(false);
    overtake.opened({}, () => 0);
    expect(overtake.watch("n")).toBe(true);
  });

  it("watches nothing without a socket or a readable queue", () => {
    const none = new CheckOvertake();
    none.opened(undefined, () => 0);
    expect(none.watch("n")).toBe(false);
    expect(opened(null).watch("n")).toBe(false);
  });
});
