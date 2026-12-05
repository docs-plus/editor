import { describe, expect, it } from "bun:test";

import { parseDocChannelMessage } from "@/lib/platform/web/library/doc-channel";
import {
  docLockName,
  MAINTENANCE_LOCK,
  queueLock,
  stealLock,
  withLockIfAvailable,
  withMaintenance,
} from "@/lib/platform/web/library/web-lease";
import { tryLock } from "@/lib/web-locks";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

describe("web lease locks", () => {
  it("names one lock per document and one for maintenance", () => {
    expect(docLockName("abc")).toBe("tinydocy-lib/doc/abc");
    expect(MAINTENANCE_LOCK).toBe("tinydocy-lib/maintenance");
  });

  it("takes a free lock, and finds a held one busy", async () => {
    const locks = new FakeLocks();
    const first = await tryLock(locks, "x");
    expect(first).not.toBeNull();
    expect(await tryLock(locks, "x")).toBeNull();
    first?.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(await tryLock(locks, "x")).not.toBeNull();
  });

  it("grants a queued request on release, and aborts one through its signal", async () => {
    const locks = new FakeLocks();
    const held = await tryLock(locks, "x");
    const aborted = new AbortController();
    const dropped = queueLock(locks, "x", aborted.signal);
    const waiting = queueLock(locks, "x", new AbortController().signal);
    aborted.abort();
    await expect(dropped).rejects.toThrow();
    held?.release();
    const next = await waiting;
    expect(locks.isHeld("x")).toBe(true);
    next.release();
  });

  it("reports a steal to the old holder, never its own release", async () => {
    const locks = new FakeLocks();
    const old = await tryLock(locks, "x");
    let stolen = false;
    void old?.stolen.then(() => {
      stolen = true;
    });
    const thief = await stealLock(locks, "x");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stolen).toBe(true);

    let thiefStolen = false;
    void thief.stolen.then(() => {
      thiefStolen = true;
    });
    thief.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(thiefStolen).toBe(false);
  });

  it("runs maintenance in one tab at a time, and never without Web Locks", async () => {
    const locks = new FakeLocks();
    let inner: unknown;
    const outer = await withMaintenance(locks, async () => {
      inner = await withMaintenance(locks, () => "second");
      return "first";
    });
    expect(outer).toEqual({ ran: true, value: "first" });
    expect(inner).toEqual({ ran: false, reason: "busy" });
    expect(await withMaintenance(null, () => 1)).toEqual({
      ran: false,
      reason: "unsupported",
    });
    expect(await withLockIfAvailable(locks, "y", () => 2)).toEqual({
      ran: true,
      value: 2,
    });
  });
});

describe("doc channel messages", () => {
  const bytes = new Uint8Array([1, 2]);

  it("accepts each message the protocol knows", () => {
    for (const message of [
      { type: "hello", from: "t", sv: bytes },
      { type: "diff", from: "t", to: "u", update: bytes },
      { type: "update", from: "t", update: bytes },
      { type: "final", from: "t", update: bytes },
      { type: "writer", from: "t" },
      { type: "handoff-request", from: "t" },
      { type: "handoff-ready", from: "t", to: "u" },
      { type: "flush-request", from: "t", id: "1" },
      { type: "flushed", from: "t", id: "1" },
      { type: "rename", from: "t", title: "Q4" },
    ]) {
      expect(parseDocChannelMessage(message)).toBe(message as never);
    }
  });

  it("ignores malformed messages", () => {
    for (const data of [
      null,
      "hello",
      { type: "hello", from: "t" },
      { type: "update", from: "t", update: [1, 2] },
      { type: "diff", from: "t", update: bytes },
      { type: "writer" },
      { type: "writer", from: "x".repeat(201) },
      { type: "rename", from: "t", title: "x".repeat(1001) },
      { type: "unknown", from: "t" },
    ]) {
      expect(parseDocChannelMessage(data)).toBeNull();
    }
  });
});
