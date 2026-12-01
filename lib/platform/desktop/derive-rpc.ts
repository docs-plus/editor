/**
 * The derive queue's storage on desktop (offline data-model revision
 * §4.3, LK4a): `derive.next` and `derive.put` over the preload's
 * `window.tinydocy`. Main skips documents open in an editor, remembers
 * what it handed this window, and forwards a `derive.put` only for those
 * or for a document this window holds (SEC-003).
 *
 * Main answers every call with an `IpcResult` and never throws across IPC
 * (an `ipcRenderer.invoke` rejection would lose the code), so a refusal
 * arrives with its storage code and rejects here as a `DeriveCallError`
 * carrying it: `invalid_argument` skips the document, a library refusal
 * (`library_read_only`, `library_too_new`…) stops the queue, anything else
 * waits for the next `wake()`. `rate_limited` (main's derive budget) is
 * waited out and retried here.
 *
 * Every call crosses main (`client.ts` path). A direct port to the storage
 * worker was measured and not built (P2.5b, `docs/research/2026-11-30-p2-5b-storage-port.md`).
 */
import type { IpcResult, TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { DeriveCallError } from "@/lib/links/derive-queue";
import type { DeriveStorage } from "@/lib/links/derive-worker-protocol";

/** Waits between `rate_limited` retries: main's derive budget refills. */
export const DERIVE_RETRY_MS = [250, 500, 1000, 2000, 4000, 4000, 4000];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A queue that stopped (`stopped`): its calls end here, before main. */
const STOPPED = "stopped";

export interface IpcDeriveStorageOptions {
  /** Aborted when the queue stops: retries end and nothing more is sent. */
  readonly signal?: AbortSignal;
  /** Tests: the wait between retries. */
  readonly sleep?: (ms: number) => Promise<unknown>;
}

/**
 * One call: a `rate_limited` answer (main's derive budget is spent for
 * now) is waited out and retried, so the drain slows instead of stopping;
 * past {@link DERIVE_RETRY_MS} (about 16 s, under the worker's 30 s call
 * timeout) it fails like any other refusal. Once `signal` aborts, it sends
 * nothing more: a retry must not take the queue back for a window whose
 * worker is gone.
 */
async function invoke<T>(
  op: string,
  send: () => Promise<IpcResult<T>>,
  options: IpcDeriveStorageOptions,
): Promise<T> {
  const sleep = options.sleep ?? wait;
  for (let attempt = 0; ; attempt += 1) {
    if (options.signal?.aborted)
      throw new DeriveCallError(`${op}: ${STOPPED}`, STOPPED);
    const result = await send();
    if (result.ok) return result.value;
    const { code } = result.error;
    const delay = DERIVE_RETRY_MS[attempt];
    if (code !== "rate_limited" || delay === undefined)
      throw new DeriveCallError(`${op}: ${code}`, code);
    await sleep(delay);
  }
}

export function createIpcDeriveStorage(
  bridge: TinydocyBridge,
  options: IpcDeriveStorageOptions = {},
): DeriveStorage {
  return {
    nextDerive(skip) {
      return invoke(
        "derive.next",
        () => bridge.invoke("derive.next", { skip: [...skip] }),
        options,
      );
    },
    putDerived(docId, atSeq, rows) {
      return invoke(
        "derive.put",
        () =>
          bridge.invoke("derive.put", {
            docId,
            atSeq,
            rows: {
              links: [...rows.links],
              headings: [...rows.headings],
              title: rows.title,
              snippet: rows.snippet,
            },
          }),
        options,
      );
    },
  };
}
