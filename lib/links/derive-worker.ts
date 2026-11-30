/**
 * The derive queue's dedicated Web Worker (offline data-model revision
 * §4.3, LK4a). Started by `derive-worker-host.ts` in the library window;
 * applying an 8 MiB update is a long task, and it happens here, never on a
 * thread that handles input.
 */
import {
  type Endpoint,
  type FromDeriveWorker,
  serveDeriveQueue,
  type ToDeriveWorker,
} from "./derive-worker-protocol";

serveDeriveQueue(
  globalThis as unknown as Endpoint<ToDeriveWorker, FromDeriveWorker>,
);
