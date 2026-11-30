import { describe, expect, it } from "bun:test";

import type { DerivedRows } from "@/lib/headless/derive";
import {
  createDeriveQueue,
  DeriveCallError,
  type DeriveEvent,
  type DeriveJob,
  type DeriveQueueOptions,
  type DeriveSource,
  FOCUSED_INTERVAL_MS,
  MAX_FAILED,
} from "@/lib/links/derive-queue";

/**
 * The derive queue (offline revision §4.3, LK4a) on an in-memory source
 * and a fake clock: one document per call, the focused duty cycle,
 * failures skipped for the session, stale writes retried, idle and wake.
 */
const ROWS: DerivedRows = { links: [], headings: [], title: "", snippet: "" };

type Doc = { head: number; derived: number | null };

function memorySource(ids: readonly string[]) {
  const docs = new Map<string, Doc>(
    ids.map((id) => [id, { head: 1, derived: null }]),
  );
  const skips: string[][] = [];
  const puts: { docId: string; atSeq: number }[] = [];
  /** Runs between a job's `next` and its `put` (an append racing a derive). */
  let beforePut: ((docId: string) => void) | null = null;
  const source: DeriveSource = {
    async next(skip) {
      skips.push([...skip]);
      for (const [docId, doc] of docs)
        if (doc.derived !== doc.head && !skip.includes(docId))
          return { docId, atSeq: doc.head, snapshot: null, updates: [] };
      return null;
    },
    async put(docId, atSeq) {
      beforePut?.(docId);
      puts.push({ docId, atSeq });
      const doc = docs.get(docId);
      if (!doc) return "gone";
      if (atSeq < doc.head) return "stale";
      doc.derived = atSeq;
      return "ok";
    },
  };
  return {
    docs,
    skips,
    puts,
    source,
    setBeforePut(run: ((docId: string) => void) | null) {
      beforePut = run;
    },
    stale: () => [...docs.values()].filter((d) => d.derived !== d.head).length,
  };
}

/** A clock that only moves when the queue waits. */
function fakeTime() {
  let t = 1000;
  const waits: number[] = [];
  return {
    now: () => t,
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
      await Promise.resolve();
    },
  };
}

function queueOn(
  source: DeriveSource,
  options: Partial<DeriveQueueOptions> = {},
) {
  const time = fakeTime();
  const events: DeriveEvent[] = [];
  const starts: number[] = [];
  const queue = createDeriveQueue({
    source,
    now: time.now,
    sleep: time.sleep,
    derive: (job: DeriveJob) => {
      starts.push(time.now());
      return options.derive ? options.derive(job) : ROWS;
    },
    onEvent: (event) => events.push(event),
    ...Object.fromEntries(
      Object.entries(options).filter(([key]) => key !== "derive"),
    ),
  });
  return { queue, time, events, starts };
}

const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `doc-${String(i).padStart(3, "0")}`);

describe("createDeriveQueue", () => {
  it("drains every stale document, one per call", async () => {
    const mem = memorySource(ids(5));
    const { queue, events } = queueOn(mem.source);
    await queue.idle();
    expect(mem.stale()).toBe(0);
    expect(mem.puts.map((put) => put.docId)).toEqual(ids(5));
    expect(events.map((event) => event.type)).toEqual(Array(5).fill("ok"));
  });

  it(`focused: at most one document per ${FOCUSED_INTERVAL_MS} ms`, async () => {
    const mem = memorySource(ids(6));
    const { queue, starts } = queueOn(mem.source, { focused: true });
    await queue.idle();
    expect(starts).toHaveLength(6);
    for (let i = 1; i < starts.length; i += 1)
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(
        FOCUSED_INTERVAL_MS,
      );
  });

  it("not focused: unthrottled, one task turn apart", async () => {
    const mem = memorySource(ids(6));
    const { queue, time, starts } = queueOn(mem.source, { focused: false });
    await queue.idle();
    expect(starts).toHaveLength(6);
    expect(time.waits.every((ms) => ms === 0)).toBe(true);
  });

  it("follows focus changes between documents", async () => {
    const mem = memorySource(ids(4));
    const { queue, time } = queueOn(mem.source, { focused: false });
    queue.setFocused(true);
    await queue.idle();
    expect(time.waits.some((ms) => ms > 0)).toBe(true);
  });

  it("skips a document that can't be derived for the session, and reports it", async () => {
    const mem = memorySource(ids(3));
    const { queue, events } = queueOn(mem.source, {
      derive: (job) => {
        if (job.docId === "doc-001") throw new Error("Unknown names: hologram");
        return ROWS;
      },
    });
    await queue.idle();
    expect([...queue.failed]).toEqual(["doc-001"]);
    expect(events).toContainEqual({
      type: "failed",
      docId: "doc-001",
      reason: "Error: Unknown names: hologram",
    });
    // Every later call passes the failure as a skip, so it never loops.
    expect(mem.skips.at(-1)).toEqual(["doc-001"]);
    expect(mem.docs.get("doc-001")?.derived).toBeNull();
    expect(mem.docs.get("doc-002")?.derived).toBe(1);
  });

  it("skips a document whose rows derive.put refuses", async () => {
    const mem = memorySource(ids(2));
    const put = mem.source.put;
    mem.source.put = async (docId, atSeq, rows) => {
      if (docId === "doc-000")
        throw new DeriveCallError("too many links", "invalid_argument");
      return put(docId, atSeq, rows);
    };
    const { queue } = queueOn(mem.source);
    await queue.idle();
    expect([...queue.failed]).toEqual(["doc-000"]);
    expect(mem.docs.get("doc-001")?.derived).toBe(1);
  });

  it("derives again after a stale answer, from the newer state", async () => {
    const mem = memorySource(ids(1));
    let raced = false;
    mem.setBeforePut((docId) => {
      const doc = mem.docs.get(docId);
      if (!raced && doc) {
        raced = true;
        doc.head = 2;
      }
    });
    const { queue, events } = queueOn(mem.source);
    await queue.idle();
    expect(events.map((event) => event.type)).toEqual(["stale", "ok"]);
    expect(mem.puts).toEqual([
      { docId: "doc-000", atSeq: 1 },
      { docId: "doc-000", atSeq: 2 },
    ]);
    expect(mem.docs.get("doc-000")?.derived).toBe(2);
  });

  it("waits when nothing is stale, and looks again on wake()", async () => {
    const mem = memorySource(ids(1));
    const { queue } = queueOn(mem.source);
    await queue.idle();
    const calls = mem.skips.length;
    mem.docs.set("doc-new", { head: 3, derived: null });
    // Idle: nothing runs until the host says something changed.
    await Promise.resolve();
    expect(mem.skips.length).toBe(calls);
    queue.wake();
    await queue.idle();
    expect(mem.docs.get("doc-new")?.derived).toBe(3);
  });

  it("a wake during the last empty look runs one more look", async () => {
    const mem = memorySource(ids(1));
    const next = mem.source.next;
    let queue: ReturnType<typeof createDeriveQueue> | null = null;
    let injected = false;
    mem.source.next = async (skip) => {
      const job = await next(skip);
      if (job === null && !injected) {
        injected = true;
        mem.docs.set("doc-late", { head: 1, derived: null });
        queue?.wake();
      }
      return job;
    };
    queue = queueOn(mem.source).queue;
    await queue.idle();
    expect(mem.stale()).toBe(0);
  });

  it("stops on a failed look, and resumes on wake()", async () => {
    const mem = memorySource(ids(2));
    const next = mem.source.next;
    let broken = true;
    mem.source.next = async (skip) => {
      if (broken) throw new Error("storage restarting");
      return next(skip);
    };
    const { queue, events } = queueOn(mem.source);
    await queue.idle();
    expect(events).toEqual([
      { type: "error", code: null, reason: "Error: storage restarting" },
    ]);
    broken = false;
    queue.wake();
    await queue.idle();
    expect(mem.stale()).toBe(0);
  });

  it("a passing put failure fails no document: it waits for wake()", async () => {
    const mem = memorySource(ids(2));
    const put = mem.source.put;
    let restarting = true;
    mem.source.put = async (docId, atSeq, rows) => {
      if (restarting)
        throw new DeriveCallError("worker restarting", "worker_restarting");
      return put(docId, atSeq, rows);
    };
    const { queue, events } = queueOn(mem.source);
    await queue.idle();
    expect(queue.failed.size).toBe(0);
    expect(events).toEqual([
      {
        type: "error",
        code: "worker_restarting",
        reason: "DeriveCallError: worker restarting",
      },
    ]);
    restarting = false;
    queue.wake();
    await queue.idle();
    expect(mem.stale()).toBe(0);
  });

  for (const call of ["next", "put"] as const)
    it(`stops for good when the library refuses every write (${call})`, async () => {
      const mem = memorySource(ids(3));
      const refuse = async () => {
        throw new DeriveCallError("library_read_only", "library_read_only");
      };
      if (call === "next") mem.source.next = refuse;
      else mem.source.put = refuse;
      const { queue, events } = queueOn(mem.source);
      await queue.idle();
      expect(events).toEqual([
        {
          type: "refused",
          code: "library_read_only",
          reason: "DeriveCallError: library_read_only",
        },
      ]);
      expect(queue.failed.size).toBe(0);
      const looks = mem.skips.length;
      queue.wake();
      await queue.idle();
      expect(mem.skips.length).toBe(looks);
    });

  it(`halts after ${MAX_FAILED} failures`, async () => {
    const mem = memorySource(ids(MAX_FAILED + 5));
    const { queue, events } = queueOn(mem.source, {
      focused: false,
      derive: () => {
        throw new Error("broken build");
      },
    });
    await queue.idle();
    expect(queue.failed.size).toBe(MAX_FAILED);
    expect(events.at(-1)).toEqual({ type: "halted", failed: MAX_FAILED });
    queue.wake();
    await queue.idle();
    expect(queue.failed.size).toBe(MAX_FAILED);
  });

  it("stop() ends the queue between documents", async () => {
    const mem = memorySource(ids(10));
    const { queue } = queueOn(mem.source, {
      derive: () => {
        if (mem.puts.length === 2) queue.stop();
        return ROWS;
      },
    });
    await queue.idle();
    expect(mem.puts.length).toBe(3);
    queue.wake();
    await queue.idle();
    expect(mem.puts.length).toBe(3);
  });
});
