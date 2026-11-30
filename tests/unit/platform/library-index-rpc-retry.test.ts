/**
 * `RpcLibraryIndex` under main's library budget: a write refused with the
 * retryable `rate_limited` is retried with backoff on the serial chain
 * (so `written()` waits for it), never dropped; once the retries are
 * spent the host hears of it (`onError`) and the snapshot shows what
 * storage holds. Through the renderer's IPC adapter, on the engine.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { flushForQuit } from "@/components/desktop/desktop-root";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { createIpcLibraryCall } from "@/lib/platform/desktop/ipc-library-index";
import {
  RETRY_DELAYS_MS,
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

/**
 * A bridge that answers like main: the first `refusals` calls of each op
 * in `limited` are refused with `rate_limited`, the rest reach storage.
 */
function setup(limited: Record<string, number>) {
  const temp = createTempDir("tinydocy-retry-");
  // A clock that always moves, so two Trash entries never share a time.
  let last = 0;
  const now = () => {
    last = Math.max(Date.now(), last + 1);
    return last;
  };
  const library: Library = openTestLibrary(temp.dir, createNodeHost({ now }));
  const transport = inProcessTransport(library);
  cleanups.push(() => {
    void transport.close();
    temp.cleanUp();
  });
  const refused: string[] = [];
  const bridge = {
    build: "test",
    invoke: async (channel: string, args: unknown) => {
      const op = channel.startsWith("index.")
        ? channel.slice("index.".length)
        : "flush";
      if ((limited[op] ?? 0) > 0) {
        limited[op] -= 1;
        refused.push(op);
        return { ok: false, error: { code: "rate_limited", retryable: true } };
      }
      try {
        return {
          ok: true,
          value: await transport.call(op as never, args as never),
        };
      } catch (error) {
        return { ok: false, error };
      }
    },
    on: () => () => undefined,
  } as unknown as TinydocyBridge;
  const waits: number[] = [];
  const errors: string[] = [];
  const call = createIpcLibraryCall(bridge);
  const index = new RpcLibraryIndex({
    call,
    renameTitle: async () => {},
    sleep: async (ms) => {
      waits.push(ms);
    },
    onError: (error, op) =>
      errors.push(`${op}: ${(error as { code?: string }).code}`),
  });
  return { library, index, call, refused, waits, errors };
}

describe("RpcLibraryIndex retries a rate-limited write", () => {
  test("New Document reaches storage after two refusals", async () => {
    const { library, index, refused, waits, errors } = setup({ createDoc: 2 });
    await index.load();
    const entry = index.create({ title: "Plan" });
    expect(entry).not.toBeNull();
    await index.written();
    expect(refused).toEqual(["createDoc", "createDoc"]);
    expect(waits).toEqual(RETRY_DELAYS_MS.slice(0, 2));
    expect(library.sidebar().docs.map((doc) => doc.id)).toEqual([
      entry?.id ?? "",
    ]);
    expect(errors).toEqual([]);
    expect(index.snapshot().items.map((doc) => doc.id)).toEqual([
      entry?.id ?? "",
    ]);
  });

  test("Empty Trash purges every item although each purge is refused once", async () => {
    const limited = setup({ purgeDoc: 2 });
    const c = limited.library.createDoc({ title: "C" });
    const d = limited.library.createDoc({ title: "D" });
    await limited.index.load();
    await limited.index.trash([c.id, d.id]);
    limited.index.purgeTrash();
    await limited.index.settle();
    expect(limited.refused).toEqual(["purgeDoc", "purgeDoc"]);
    expect(limited.library.trashList().items).toEqual([]);
    expect(limited.library.trashList().docCount).toBe(0);
    expect(limited.index.snapshot().trashCount).toBe(0);
    expect(limited.errors).toEqual([]);
  });

  test("past the last retry the host is told and the snapshot shows storage", async () => {
    const tries = RETRY_DELAYS_MS.length + 1;
    const { library, index, refused, errors } = setup({ createDoc: tries });
    await index.load();
    index.create({ title: "Lost" });
    await index.written();
    // Written() waited for every retry and the reload after the refusal.
    expect(refused).toHaveLength(tries);
    expect(errors).toEqual(["createDoc: rate_limited"]);
    expect(library.sidebar().docs).toEqual([]);
    expect(index.snapshot().items).toEqual([]);
  });
});

describe("a quit or close flush during a retry", () => {
  /**
   * An index whose write is refused forever and whose backoff never ends
   * on its own: only stopRetries can let `written()` settle, so a broken
   * one hangs the test (no wall-clock budget needed).
   */
  async function stuckInBackoff(errors: string[]) {
    const { call } = setup({ createDoc: 100 });
    let waiting = 0;
    const index = new RpcLibraryIndex({
      call,
      renameTitle: async () => {},
      sleep: () => {
        waiting += 1;
        return new Promise<void>(() => {});
      },
      onError: (error, op) =>
        errors.push(`${op}: ${(error as { code?: string }).code}`),
    });
    await index.load();
    index.create({ title: "Pending" });
    while (waiting === 0) await new Promise((r) => setTimeout(r, 0));
    return index;
  }

  test("stopRetries ends the backoff and reports the write", async () => {
    const errors: string[] = [];
    const index = await stuckInBackoff(errors);
    index.stopRetries();
    await index.written();
    expect(errors).toEqual(["createDoc: rate_limited"]);
  });

  test("the window's saves start at once, not behind the library's backoff", async () => {
    const errors: string[] = [];
    const index = await stuckInBackoff(errors);
    let saving = false;
    const flushed = flushForQuit(index, {
      async flush() {
        saving = true;
      },
    });
    // Started in the same turn as the request, before any backoff ends.
    expect(saving).toBe(true);
    await flushed;
    expect(errors).toEqual(["createDoc: rate_limited"]);
  });
});
