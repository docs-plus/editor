/**
 * Starts the derive queue's Web Worker (`derive-worker.ts`) and forwards
 * its storage calls to `storage`. The library window calls it once, then
 * `setFocused` on focus and blur and `wake` on `index.changed`; `stop`
 * ends the queue and the worker.
 *
 * A worker that fails to load or throws, or a message that can't be read,
 * is reported through `onEvent` as an `error`; a call the host never
 * answers fails in the worker after `CALL_TIMEOUT_MS`.
 */
import type { DeriveEvent } from "./derive-queue";
import {
  attachDeriveWorker,
  type DeriveStorage,
  type DeriveWorkerHandle,
} from "./derive-worker-protocol";

export function startDeriveWorker(
  storage: DeriveStorage,
  options: { focused?: boolean; onEvent?: (event: DeriveEvent) => void } = {},
): DeriveWorkerHandle {
  const worker = new Worker(new URL("./derive-worker.ts", import.meta.url), {
    type: "module",
    name: "derive",
  });
  worker.addEventListener("error", (event) => {
    options.onEvent?.({
      type: "error",
      code: "worker_error",
      reason: event.message || "the derive worker failed",
    });
  });
  worker.addEventListener("messageerror", () => {
    options.onEvent?.({
      type: "error",
      code: "message_error",
      reason: "a derive worker message could not be read",
    });
  });
  const handle = attachDeriveWorker(worker, storage, options);
  return {
    ...handle,
    stop() {
      handle.stop();
      worker.terminate();
    },
  };
}
