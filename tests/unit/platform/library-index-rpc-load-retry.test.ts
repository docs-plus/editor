/**
 * `RpcLibraryIndex` when a window's first library load fails (#516): it
 * tries again on `LOAD_RETRY_DELAYS_MS`, and at once on a change event,
 * until the library loads, the tries are spent or the window goes away;
 * a window whose library loaded schedules nothing. A fake clock: every
 * wait is recorded and ended by the test.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { createNodeHost } from "@/desktop/storage/node-host";
import {
  LOAD_RETRY_DELAYS_MS,
  RpcLibraryIndex,
} from "@/lib/platform/desktop/library-index-rpc";
import { inProcessTransport } from "@/tests/helpers/library-index-harness";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Wait {
  ms: number;
  signal?: AbortSignal;
  end(): void;
}

/** Lets queued promise work run (the index's serial chain). */
const flushed = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A library behind a switch: while `down`, every call is refused as main
 * refuses it with the library unavailable. Inner retries are off, so each
 * load is one try.
 */
function setup(options: { loadRetryDelaysMs?: readonly number[] } = {}) {
  const temp = createTempDir("tinydocy-load-retry-");
  const library = openTestLibrary(temp.dir, createNodeHost());
  const transport = inProcessTransport(library);
  cleanups.push(() => {
    void transport.close();
    temp.cleanUp();
  });
  const state: {
    down: boolean;
    calls: number;
    reads: number;
    hold?: Promise<void>;
    failOnce?: string;
  } = { down: true, calls: 0, reads: 0 };
  const waits: Wait[] = [];
  const errors: string[] = [];
  const events: string[] = [];
  const index = new RpcLibraryIndex({
    call: (async (op: string, args: unknown) => {
      state.calls += 1;
      if (state.hold) await state.hold;
      if (state.down)
        throw Object.assign(new Error("library_unavailable"), {
          code: "library_unavailable",
        });
      if (op === state.failOnce) {
        state.failOnce = undefined;
        throw Object.assign(new Error("rate_limited"), {
          code: "rate_limited",
        });
      }
      if (op === "sidebar") state.reads += 1;
      return transport.call(op as never, args as never);
    }) as never,
    renameTitle: async () => {},
    retryDelaysMs: [],
    ...options,
    sleep: (ms, signal) =>
      new Promise<void>((end) => {
        waits.push({ ms, signal, end });
      }),
    onError: (_error, op) => errors.push(op),
  });
  cleanups.push(() => index.destroy());
  index.subscribe((type) => events.push(type));
  /** Ends the latest wait and lets the try it starts run. */
  const elapse = async () => {
    waits.at(-1)?.end();
    await flushed();
    await index.written();
  };
  return { library, index, state, waits, errors, events, elapse };
}

describe("a window's first library load fails", () => {
  test("it tries again on the schedule and stops after the last try", async () => {
    const { index, waits, errors, elapse } = setup();
    await index.load();
    for (let i = 0; i < LOAD_RETRY_DELAYS_MS.length; i++) await elapse();
    expect(waits.map((wait) => wait.ms)).toEqual([...LOAD_RETRY_DELAYS_MS]);
    expect(LOAD_RETRY_DELAYS_MS.slice(0, 4)).toEqual([
      5_000, 15_000, 30_000, 60_000,
    ]);
    expect(LOAD_RETRY_DELAYS_MS).toHaveLength(10);
    // Spent: nothing more is scheduled, and the host heard once.
    await elapse();
    expect(waits).toHaveLength(LOAD_RETRY_DELAYS_MS.length);
    expect(errors).toEqual(["reload"]);
    expect(index.snapshot().ready).toBe(false);
  });

  test("the library loads on the try after storage answers again", async () => {
    const { library, index, state, waits, events, elapse } = setup();
    const doc = library.createDoc({ title: "Found" });
    library.trashDoc(doc.id);
    const kept = library.createDoc({ title: "Kept" });
    await index.load();
    await elapse();
    expect(index.snapshot().ready).toBe(false);
    state.down = false;
    await elapse();
    const snapshot = index.snapshot();
    expect(snapshot.ready).toBe(true);
    expect(snapshot.items.map((item) => item.id)).toEqual([kept.id]);
    expect(snapshot.trashed?.map((item) => item.id)).toEqual([doc.id]);
    expect(events.at(-1)).toBe("load");
    expect(waits.map((wait) => wait.ms)).toEqual([5_000, 15_000]);
    // Writable from then on (Restore works).
    await index.restore([{ id: doc.id, title: "Found" }]);
    expect(library.trashList().items).toEqual([]);
  });

  test("a change event loads at once and ends the scheduled wait", async () => {
    const { index, state, waits } = setup();
    await index.load();
    expect(waits).toHaveLength(1);
    state.down = false;
    index.indexChanged(7);
    await index.written();
    expect(index.snapshot().ready).toBe(true);
    expect(waits[0]?.signal?.aborted).toBe(true);
    // The wait ending later starts nothing.
    const calls = state.calls;
    waits[0]?.end();
    await flushed();
    await index.written();
    expect(state.calls).toBe(calls);
    expect(waits).toHaveLength(1);
  });

  test("a change event that fails too keeps the one schedule", async () => {
    const { index, waits, errors } = setup();
    await index.load();
    index.indexChanged(3);
    await index.written();
    expect(waits.map((wait) => wait.ms)).toEqual([5_000]);
    expect(waits[0]?.signal?.aborted).toBe(false);
    expect(errors).toEqual(["reload"]);
  });

  for (const [name, end] of [
    [
      "closing the window (destroy)",
      (index: RpcLibraryIndex) => index.destroy(),
    ],
    [
      "a quit or close flush (stopRetries)",
      (index: RpcLibraryIndex) => index.stopRetries(),
    ],
  ] as const) {
    test(`${name} ends the wait and nothing is tried again`, async () => {
      const { index, state, waits } = setup();
      await index.load();
      const calls = state.calls;
      end(index);
      expect(waits[0]?.signal?.aborted).toBe(true);
      state.down = false;
      waits[0]?.end();
      await flushed();
      await index.written();
      expect(state.calls).toBe(calls);
      expect(waits).toHaveLength(1);
      expect(index.snapshot().ready).toBe(false);
    });
  }

  test("a change event while a retry's load is in flight loads once", async () => {
    const { library, index, state, waits, events } = setup();
    await index.load();
    // A change storage made before the retry's load reads the library.
    library.createDoc({ title: "Before the read" });
    const rev = library.sidebar().rev;
    state.down = false;
    let open = () => {};
    state.hold = new Promise<void>((resolve) => {
      open = resolve;
    });
    waits[0]?.end();
    await flushed();
    index.indexChanged(rev);
    state.hold = undefined;
    open();
    await flushed();
    await index.written();
    expect(index.snapshot().ready).toBe(true);
    expect(state.reads).toBe(1);
    expect(events.filter((type) => type === "change")).toEqual([]);
  });

  test("a retry whose wait ends behind a change event's load loads once", async () => {
    const { index, state, waits } = setup();
    await index.load();
    state.down = false;
    let open = () => {};
    state.hold = new Promise<void>((resolve) => {
      open = resolve;
    });
    index.indexChanged(1);
    await flushed();
    // The scheduled wait ends while the change event's load is in flight.
    waits[0]?.end();
    await flushed();
    state.hold = undefined;
    open();
    await flushed();
    await index.written();
    expect(index.snapshot().ready).toBe(true);
    expect(state.reads).toBe(1);
  });

  test("a change event after a quit or close flush starts no first load", async () => {
    const { index, state } = setup();
    await index.load();
    index.stopRetries();
    const calls = state.calls;
    state.down = false;
    index.indexChanged(2);
    await flushed();
    await index.written();
    expect(state.calls).toBe(calls);
    expect(index.snapshot().ready).toBe(false);
  });

  test("[] turns the retries off", async () => {
    const { index, waits } = setup({ loadRetryDelaysMs: [] });
    await index.load();
    await flushed();
    expect(waits).toEqual([]);
  });
});

test("a reload that fails after its sidebar read leaves the next change free to load", async () => {
  const { library, index, state } = setup();
  state.down = false;
  await index.load();
  let open = () => {};
  state.hold = new Promise<void>((resolve) => {
    open = resolve;
  });
  library.createDoc({ title: "A" });
  index.indexChanged(library.sidebar().rev);
  await flushed();
  library.createDoc({ title: "B" });
  index.indexChanged(library.sidebar().rev);
  state.failOnce = "trashList";
  state.hold = undefined;
  open();
  await flushed();
  await index.written();
  expect(
    index
      .snapshot()
      .items.map((item) => item.title)
      .sort(),
  ).toEqual(["A", "B"]);
});

test("a window whose library loads schedules nothing", async () => {
  const { index, state, waits } = setup();
  state.down = false;
  await index.load();
  index.indexChanged(1);
  await index.written();
  expect(index.snapshot().ready).toBe(true);
  expect(waits).toEqual([]);
});

test("the default clock's timer is cleared when the window closes", async () => {
  const temp = createTempDir("tinydocy-load-retry-");
  cleanups.push(() => temp.cleanUp());
  const live = new Set<unknown>();
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const spySet = ((run: () => void, ms?: number) => {
    const timer = realSet(() => {
      live.delete(timer);
      run();
    }, ms);
    if (ms === LOAD_RETRY_DELAYS_MS[0]) live.add(timer);
    return timer;
  }) as typeof setTimeout;
  const spyClear = ((timer: ReturnType<typeof setTimeout>) => {
    live.delete(timer);
    realClear(timer);
  }) as typeof clearTimeout;
  globalThis.setTimeout = spySet;
  globalThis.clearTimeout = spyClear;
  try {
    const index = new RpcLibraryIndex({
      call: (async () => {
        throw new Error("library_unavailable");
      }) as never,
      renameTitle: async () => {},
      retryDelaysMs: [],
    });
    await index.load();
    expect(live.size).toBe(1);
    index.destroy();
    expect(live.size).toBe(0);
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
});
