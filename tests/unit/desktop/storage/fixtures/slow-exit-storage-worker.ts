/**
 * A stand-in storage worker for `client-shutdown.test.ts` (#223): it opens,
 * then answers `shutdown` per `workerData.mode` and stays alive afterwards,
 * the way the real worker does while its copy thread sits in a native call
 * (Node joins that thread before the worker can exit).
 */
import { parentPort, workerData } from "node:worker_threads";

const port = parentPort;
if (!port) throw new Error("must run in a worker_thread");
const { mode } = workerData as { mode: "reply" | "silent" };

port.postMessage({
  type: "ready",
  status: { readOnly: false, uncleanExit: false },
  openMs: 0,
});
// Keeps this thread alive: it never exits on its own.
setInterval(() => {}, 1000);
port.on("message", (request: { id: number; op: string }) => {
  if (request.op === "shutdown" && mode === "reply")
    port.postMessage({
      type: "reply",
      id: request.id,
      result: { ok: true, value: null },
    });
});
