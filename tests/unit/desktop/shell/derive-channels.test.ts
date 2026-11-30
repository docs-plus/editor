/**
 * `derive.next` and `derive.put` (LK4a, offline data-model revision §4.3):
 * the guards cap the rows' shape (step 2), main forwards `derive.put` only
 * for a document it handed that window or one the window holds (SEC-003),
 * `derive.next` skips documents open in an editor, one window runs the
 * queue at a time, and the renderer's transport maps refusals to errors.
 */
import { describe, expect, test } from "bun:test";

import { MAX_DERIVE_GRANTS } from "@/desktop/main/derive-handlers";
import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { calls, type TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  DERIVE_BUDGET_TIME_MS,
  DERIVE_BUDGET_WINDOW_MS,
  DERIVE_LEASE_IDLE_MS,
  MAX_DERIVE_SKIP,
  MAX_DERIVED_CONTEXT,
  MAX_DERIVED_ROWS,
  MAX_DERIVED_TEXT,
} from "@/desktop/shared/limits";
import {
  createDeriveQueue,
  DeriveCallError,
  type DeriveEvent,
  MAX_FAILED,
} from "@/lib/links/derive-queue";
import {
  createIpcDeriveStorage,
  DERIVE_RETRY_MS,
} from "@/lib/platform/desktop/derive-rpc";

const A = 1;
const B = 2;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const KEY = "0123456789abcdef0123456789abcdef";

const link = (ord = 0) => ({
  ord,
  src_toc_id: "",
  target_key: KEY,
  target_toc_id: "",
  text: "the guide",
  context: "Pack what the guide says.",
});
const heading = (ord = 0) => ({ ord, toc_id: "t1", level: 2, text: "Camp" });
const rows = (over: Record<string, unknown> = {}) => ({
  links: [link()],
  headings: [heading()],
  title: "Trip log",
  snippet: "Pack what the guide says.",
  ...over,
});
const put = (docId = DOC, over: Record<string, unknown> = {}) => ({
  docId,
  atSeq: 3,
  rows: rows(over),
});

function setup(stale: string[] = [DOC], clock = { now: 0 }) {
  const registry = new OpenDocRegistry();
  /** Set to hold `nextDerive` until `release()`; `meterMs` is its measured time. */
  const gate: { hold: Promise<void> | null; meterMs: number } = {
    hold: null,
    meterMs: 0,
  };
  const seen: Array<{ op: string; args: unknown }> = [];
  const logged: Array<{ event: string; fields: unknown }> = [];
  const queue = [...stale];
  const call = (async (op: string, args: unknown, meter?: { ms?: number }) => {
    seen.push({ op, args });
    if (meter) meter.ms = gate.meterMs;
    if (op === "nextDerive") {
      if (gate.hold) await gate.hold;
      const docId = queue.shift();
      return docId === undefined
        ? null
        : {
            docId,
            atSeq: 3,
            snapshot: null,
            updates: [new Uint8Array([1])],
            maxSeq: 3,
            schema: 1,
          };
    }
    if (op === "putDerived") return "ok";
    return null;
  }) as StorageCall;
  const { handlers, forgetWindow, closeWindow } = createDocHandlers({
    registry,
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test-build",
    log: (event, fields) => logged.push({ event, fields }),
    now: () => clock.now,
  });
  return {
    handlers,
    forgetWindow,
    closeWindow,
    registry,
    seen,
    logged,
    queue,
    gate,
    clock,
  };
}

describe("derive guards (§4.3 step 2)", () => {
  const next = calls["derive.next"].req;
  const guard = calls["derive.put"].req;

  test("accept the rows the headless deriver makes", () => {
    expect(guard(put())).toBe(true);
    expect(guard(put(DOC, { links: [], headings: [] }))).toBe(true);
    // Imported documents keep any engine id.
    expect(guard(put("doc-0001"))).toBe(true);
    expect(next({ skip: [] })).toBe(true);
    expect(next({ skip: [DOC, "doc-0001"] })).toBe(true);
  });

  test("target_key is 32 lowercase hex characters", () => {
    for (const target_key of [
      KEY.toUpperCase(),
      KEY.slice(1),
      `${KEY}0`,
      `${KEY.slice(1)}g`,
      "",
    ])
      expect(guard(put(DOC, { links: [{ ...link(), target_key }] }))).toBe(
        false,
      );
  });

  test("heading level is 1–6", () => {
    for (const level of [1, 6])
      expect(guard(put(DOC, { headings: [{ ...heading(), level }] }))).toBe(
        true,
      );
    for (const level of [0, 7, 2.5, "2"])
      expect(guard(put(DOC, { headings: [{ ...heading(), level }] }))).toBe(
        false,
      );
  });

  test("text at most 160 characters, context at most 240", () => {
    const long = (n: number) => "x".repeat(n);
    expect(
      guard(put(DOC, { links: [{ ...link(), text: long(MAX_DERIVED_TEXT) }] })),
    ).toBe(true);
    expect(
      guard(
        put(DOC, { links: [{ ...link(), text: long(MAX_DERIVED_TEXT + 1) }] }),
      ),
    ).toBe(false);
    expect(
      guard(
        put(DOC, {
          headings: [{ ...heading(), text: long(MAX_DERIVED_TEXT + 1) }],
        }),
      ),
    ).toBe(false);
    expect(
      guard(
        put(DOC, {
          links: [{ ...link(), context: long(MAX_DERIVED_CONTEXT) }],
        }),
      ),
    ).toBe(true);
    expect(
      guard(
        put(DOC, {
          links: [{ ...link(), context: long(MAX_DERIVED_CONTEXT + 1) }],
        }),
      ),
    ).toBe(false);
    expect(MAX_DERIVED_TEXT).toBe(160);
    expect(MAX_DERIVED_CONTEXT).toBe(240);
  });

  test("at most 5,000 link rows and 5,000 heading rows", () => {
    const many = <T>(n: number, row: (ord: number) => T) =>
      Array.from({ length: n }, (_, ord) => row(ord));
    expect(MAX_DERIVED_ROWS).toBe(5000);
    expect(guard(put(DOC, { links: many(5000, link) }))).toBe(true);
    expect(guard(put(DOC, { links: many(5001, link) }))).toBe(false);
    expect(guard(put(DOC, { headings: many(5000, heading) }))).toBe(true);
    expect(guard(put(DOC, { headings: many(5001, heading) }))).toBe(false);
  });

  test("refuse unknown keys, a bad id, a negative seq and a long skip list", () => {
    expect(guard({ ...put(), extra: 1 })).toBe(false);
    expect(guard(put(DOC, { linksHash: "x" }))).toBe(false);
    expect(guard(put(DOC, { links: [{ ...link(), src_doc_id: DOC }] }))).toBe(
      false,
    );
    expect(guard(put("../etc"))).toBe(false);
    expect(guard({ ...put(), atSeq: -1 })).toBe(false);
    expect(guard(put(DOC, { title: "x".repeat(201) }))).toBe(false);
    expect(guard(put(DOC, { snippet: "x".repeat(301) }))).toBe(false);
    // The queue's skip list is its failures, which halt at MAX_FAILED.
    expect(MAX_DERIVE_SKIP).toBe(MAX_FAILED);
    const skip = Array.from({ length: MAX_DERIVE_SKIP + 1 }, () => DOC);
    expect(next({ skip })).toBe(false);
    expect(next({ skip: ["../etc"] })).toBe(false);
  });
});

describe("derive.put authorisation (SEC-003)", () => {
  test("refuses and logs a document main didn't hand this window", async () => {
    const { handlers, seen, logged } = setup();
    expect(await handlers["derive.put"](A, put())).toEqual({
      ok: false,
      error: { code: "forbidden", retryable: false },
    });
    expect(seen.filter((s) => s.op === "putDerived")).toEqual([]);
    expect(logged).toEqual([
      { event: "derive_refused", fields: { window: A, reason: "not_granted" } },
    ]);
  });

  test("forwards the rows for the document derive.next handed out, once", async () => {
    const { handlers, seen } = setup();
    const job = await handlers["derive.next"](A, { skip: [] });
    expect(job).toEqual({
      ok: true,
      // Only what the queue needs: no `maxSeq` or `schema`.
      value: {
        docId: DOC,
        atSeq: 3,
        snapshot: null,
        updates: [new Uint8Array([1])],
      },
    });
    expect(await handlers["derive.put"](A, put())).toEqual({
      ok: true,
      value: "ok",
    });
    expect(seen.at(-1)).toEqual({ op: "putDerived", args: put() });
    // The hand-out is spent: a second write needs a new derive.next.
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
  });

  test("a grant belongs to the window it was handed to", async () => {
    const { handlers, forgetWindow } = setup();
    await handlers["derive.next"](A, { skip: [] });
    expect((await handlers["derive.put"](B, put())).ok).toBe(false);
    // A reload ends the batch with the worker that asked for it.
    forgetWindow(A);
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
  });

  test("a window may write rows for a document it holds open", async () => {
    const { handlers, registry } = setup();
    registry.claim(OTHER, A);
    expect(await handlers["derive.put"](A, put(OTHER))).toEqual({
      ok: true,
      value: "ok",
    });
    expect((await handlers["derive.put"](B, put(OTHER))).ok).toBe(false);
  });

  test("a shape violation from a granted window is refused, logged and spends the grant", async () => {
    const { handlers, logged, seen } = setup();
    await handlers["derive.next"](A, { skip: [] });
    const bad = put(DOC, { headings: [{ ...heading(), level: 9 }] });
    expect(await handlers["derive.put"](A, bad)).toEqual({
      ok: false,
      error: { code: "invalid_argument", retryable: false },
    });
    expect(logged.at(-1)).toEqual({
      event: "derive_refused",
      fields: { window: A, reason: "shape" },
    });
    expect(seen.filter((s) => s.op === "putDerived")).toEqual([]);
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
  });

  test("the grant is checked on the id alone, before the full shape check", async () => {
    const { handlers, logged } = setup();
    // 10,001 rows (over the cap) from a window with no grant: refused as
    // forbidden, which only reading the id can tell.
    const flood = put(DOC, {
      links: Array.from({ length: 10_001 }, (_, ord) => link(ord)),
    });
    expect(await handlers["derive.put"](A, flood)).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(logged).toEqual([
      { event: "derive_refused", fields: { window: A, reason: "not_granted" } },
    ]);
    expect(
      await handlers["derive.put"](A, { ...put(), docId: "../x" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
  });

  test("a write refused by the time budget keeps its grant for the retry", async () => {
    const { handlers, gate, clock, logged, seen } = setup();
    // The load measures the whole time budget: the write that follows is
    // refused for now, not forbidden.
    gate.meterMs = DERIVE_BUDGET_TIME_MS;
    await handlers["derive.next"](A, { skip: [] });
    gate.meterMs = 0;
    expect(await handlers["derive.put"](A, put())).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    expect(seen.filter((s) => s.op === "putDerived")).toEqual([]);
    clock.now += DERIVE_BUDGET_WINDOW_MS;
    expect(await handlers["derive.put"](A, put())).toEqual({
      ok: true,
      value: "ok",
    });
    expect(logged.filter((e) => e.event === "derive_refused")).toEqual([]);
    // Spent once the write ran.
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
  });

  test("a closed window leaves no derive state behind", async () => {
    const { handlers, closeWindow } = setup([DOC, OTHER]);
    await handlers["derive.next"](A, { skip: [] });
    closeWindow(A);
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
    // The queue is free at once.
    const job = await handlers["derive.next"](B, { skip: [] });
    expect(job.ok && (job.value as { docId: string }).docId).toBe(OTHER);
  });

  test("main remembers a bounded number of hand-outs per window", async () => {
    const ids = Array.from({ length: MAX_DERIVE_GRANTS + 1 }, () =>
      crypto.randomUUID(),
    );
    const { handlers } = setup(ids);
    for (const _ of ids) await handlers["derive.next"](A, { skip: [] });
    // The oldest was dropped; the newest still writes.
    expect((await handlers["derive.put"](A, put(ids[0]))).ok).toBe(false);
    expect((await handlers["derive.put"](A, put(ids.at(-1)))).ok).toBe(true);
  });
});

describe("derive.next", () => {
  test("skips documents main's registry has claimed, plus the queue's failures", async () => {
    const { handlers, registry, seen } = setup();
    registry.claim(OTHER, B);
    await handlers["derive.next"](A, { skip: ["doc-0001"] });
    expect(seen).toEqual([
      { op: "nextDerive", args: { skip: ["doc-0001", OTHER] } },
    ]);
  });

  test("one window runs the queue; another takes over once it is gone", async () => {
    const { handlers, forgetWindow, seen, queue } = setup([DOC, OTHER]);
    expect((await handlers["derive.next"](A, { skip: [] })).ok).toBe(true);
    expect(await handlers["derive.next"](B, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
    expect(seen).toHaveLength(1);
    forgetWindow(A);
    const job = await handlers["derive.next"](B, { skip: [] });
    expect(job.ok && (job.value as { docId: string }).docId).toBe(OTHER);
    expect(queue).toEqual([]);
    // A doesn't come back while B holds the queue.
    expect(await handlers["derive.next"](A, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
  });

  test("the queue moves to another window once its holder goes idle", async () => {
    const { handlers, clock, logged } = setup([DOC, OTHER]);
    await handlers["derive.next"](A, { skip: [] });
    clock.now += DERIVE_LEASE_IDLE_MS - 1;
    expect(await handlers["derive.next"](B, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
    clock.now += 2;
    const job = await handlers["derive.next"](B, { skip: [] });
    expect(job.ok && (job.value as { docId: string }).docId).toBe(OTHER);
    expect(logged.at(-1)).toEqual({
      event: "derive_queue_moved",
      fields: { window: B },
    });
    // A's grant is still its own: its last write lands.
    expect((await handlers["derive.put"](A, put())).ok).toBe(true);
  });

  test("derive.release hands the queue on at once and drops the grants", async () => {
    const { handlers } = setup([DOC, OTHER]);
    await handlers["derive.next"](A, { skip: [] });
    expect(await handlers["derive.release"](A, {})).toEqual({
      ok: true,
      value: null,
    });
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
    const job = await handlers["derive.next"](B, { skip: [] });
    expect(job.ok && (job.value as { docId: string }).docId).toBe(OTHER);
    // Another window's release changes nothing.
    await handlers["derive.release"](A, {});
    expect(await handlers["derive.next"](A, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
    expect((await handlers["derive.release"](A, { x: 1 })).ok).toBe(false);
  });

  test("a hand-out whose page reset while it loaded grants nothing", async () => {
    const { handlers, forgetWindow, gate } = setup([DOC, OTHER]);
    let release = () => {};
    gate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = handlers["derive.next"](A, { skip: [] });
    await Promise.resolve();
    forgetWindow(A);
    gate.hold = null;
    release();
    expect(await asked).toEqual({ ok: true, value: null });
    // The new page holds no grant for it.
    expect((await handlers["derive.put"](A, put())).ok).toBe(false);
  });

  test("one call at a time per window, on the derive queue's own time budget", async () => {
    const { handlers, gate, clock } = setup(
      Array.from({ length: 10 }, () => crypto.randomUUID()),
    );
    let release = () => {};
    gate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = handlers["derive.next"](A, { skip: [] });
    expect(await handlers["derive.next"](A, { skip: [] })).toMatchObject({
      ok: false,
      error: { code: "rate_limited", retryable: true },
    });
    gate.hold = null;
    release();
    expect((await first).ok).toBe(true);
    // A load that measured the whole time budget: the next is refused
    // until the window of time turns over.
    gate.meterMs = DERIVE_BUDGET_TIME_MS;
    expect((await handlers["derive.next"](A, { skip: [] })).ok).toBe(true);
    expect(await handlers["derive.next"](A, { skip: [] })).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    gate.meterMs = 0;
    clock.now += DERIVE_BUDGET_WINDOW_MS;
    expect((await handlers["derive.next"](A, { skip: [] })).ok).toBe(true);
  });

  test("an empty queue answers null and grants nothing", async () => {
    const { handlers } = setup([]);
    expect(await handlers["derive.next"](A, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
  });

  test("needs the build handshake like every channel", async () => {
    const { dispatch } = createDocHandlers({
      registry: new OpenDocRegistry(),
      call: (async () => null) as StorageCall,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    });
    expect(await dispatch("derive.next", A, { skip: [] })).toMatchObject({
      ok: false,
      error: { code: "build_mismatch" },
    });
    await dispatch("app.hello", A, { build: "test-build" });
    expect(await dispatch("derive.next", A, { skip: [] })).toEqual({
      ok: true,
      value: null,
    });
  });
});

describe("the renderer's derive storage", () => {
  function bridgeAnswering(answer: unknown) {
    const sent: Array<{ channel: string; args: unknown }> = [];
    const bridge = {
      build: "test-build",
      invoke: async (channel: string, args: unknown) => {
        sent.push({ channel, args });
        return answer;
      },
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    return { bridge, sent };
  }

  test("sends derive.next and derive.put with plain arrays", async () => {
    const { bridge, sent } = bridgeAnswering({ ok: true, value: "ok" });
    const storage = createIpcDeriveStorage(bridge);
    await storage.nextDerive(new Set(["a"]) as unknown as string[]);
    await storage.putDerived(DOC, 3, rows());
    expect(sent).toEqual([
      { channel: "derive.next", args: { skip: ["a"] } },
      { channel: "derive.put", args: put() },
    ]);
    expect(calls["derive.put"].req(sent[1]?.args)).toBe(true);
  });

  test("rate_limited is waited out and retried, then fails like any refusal", async () => {
    const answers = [
      { ok: false, error: { code: "rate_limited", retryable: true } },
      { ok: false, error: { code: "rate_limited", retryable: true } },
      { ok: true, value: "ok" },
    ];
    let calls = 0;
    const waits: number[] = [];
    const bridge = {
      build: "test",
      invoke: async () => answers[Math.min(calls++, answers.length - 1)],
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    const storage = createIpcDeriveStorage(bridge, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(await storage.putDerived(DOC, 3, rows())).toBe("ok");
    expect(waits).toEqual(DERIVE_RETRY_MS.slice(0, 2));

    const always = {
      build: "test",
      invoke: async () => answers[0],
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    const error = await createIpcDeriveStorage(always, {
      sleep: async () => {},
    })
      .nextDerive([])
      .catch((e) => e);
    expect((error as DeriveCallError).code).toBe("rate_limited");
  });

  test("a stopped queue stops retrying and sends nothing more", async () => {
    let sent = 0;
    const bridge = {
      build: "test",
      invoke: async () => {
        sent += 1;
        return { ok: false, error: { code: "rate_limited", retryable: true } };
      },
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    const stop = new AbortController();
    const storage = createIpcDeriveStorage(bridge, {
      signal: stop.signal,
      sleep: async () => {
        stop.abort();
      },
    });
    const error = await storage.nextDerive([]).catch((e) => e);
    expect(sent).toBe(1);
    expect((error as DeriveCallError).code).toBe("stopped");
    // After the stop, nothing reaches main (no lease taken back).
    expect(await storage.putDerived(DOC, 3, rows()).catch((e) => e.code)).toBe(
      "stopped",
    );
    expect(sent).toBe(1);
  });

  test("a refusal rejects as a DeriveCallError with its code", async () => {
    const { bridge } = bridgeAnswering({
      ok: false,
      error: { code: "forbidden", retryable: false },
    });
    const storage = createIpcDeriveStorage(bridge);
    const error = await storage.putDerived(DOC, 3, rows()).catch((e) => e);
    expect(error).toBeInstanceOf(DeriveCallError);
    expect((error as DeriveCallError).code).toBe("forbidden");
  });

  /** Main's handlers behind a bridge, as the preload forwards them. */
  function throughMain(putAnswer: () => unknown) {
    const registry = new OpenDocRegistry();
    const call = (async (op: string, args: { skip?: string[] }) => {
      if (op !== "nextDerive") return putAnswer();
      return args.skip?.includes(DOC)
        ? null
        : { docId: DOC, atSeq: 3, snapshot: null, updates: [] };
    }) as StorageCall;
    const { dispatch } = createDocHandlers({
      registry,
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    });
    const bridge = {
      build: "test-build",
      invoke: (channel: string, args: unknown) =>
        dispatch(channel as never, A, args),
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    return {
      bridge,
      hello: () => dispatch("app.hello", A, { build: "test-build" }),
    };
  }

  async function drain(putAnswer: () => unknown, rows: () => unknown) {
    const { bridge, hello } = throughMain(putAnswer);
    await hello();
    const events: DeriveEvent[] = [];
    const queue = createDeriveQueue({
      source: (() => {
        const storage = createIpcDeriveStorage(bridge);
        return {
          next: (skip: readonly string[]) => storage.nextDerive(skip),
          put: (docId: string, atSeq: number, r: never) =>
            storage.putDerived(docId, atSeq, r),
        };
      })(),
      focused: false,
      derive: rows as never,
      onEvent: (event) => events.push(event),
    });
    await queue.idle();
    queue.stop();
    return events;
  }

  test("main's invalid_argument skips the document; a read-only library stops the queue", async () => {
    // A shape violation main's guard refuses: the document is skipped.
    const skipped = await drain(
      () => "ok",
      () => rows({ headings: [{ ...heading(), level: 9 }] }),
    );
    expect(skipped[0]).toMatchObject({ type: "failed", docId: DOC });
    // Storage refusing every write: the code survives main and the bridge.
    const refused = await drain(
      () => {
        throw Object.assign(new Error("read only"), {
          code: "library_read_only",
        });
      },
      () => rows(),
    );
    expect(refused).toEqual([
      expect.objectContaining({ type: "refused", code: "library_read_only" }),
    ]);
  });
});
