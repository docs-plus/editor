/**
 * Starts the derive queue's Web Worker (`derive-worker.ts`) and forwards
 * its storage calls to `storage`. The library window calls it once, then
 * `setFocused` on focus and blur and `wake` on `index.changed`; `stop`
 * ends the queue and the worker.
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
  const handle = attachDeriveWorker(worker, storage, options);
  return {
    ...handle,
    stop() {
      handle.stop();
      worker.terminate();
    },
  };
}
