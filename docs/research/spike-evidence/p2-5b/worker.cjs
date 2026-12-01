// A stand-in for the storage worker: a load answers `size` fresh bytes,
// a compact takes the bytes it was sent. Runs as a `worker_thread` (today's
// storage worker) or as a utility process (the only host a renderer's
// `MessagePortMain` can reach directly).
const { parentPort } = require("node:worker_threads");

function handle(message, reply) {
  // A port drops a message that transferred an ArrayBuffer (data null).
  if (!message) return;
  if (message.op === "load") {
    const bytes = new Uint8Array(message.size);
    bytes[message.size - 1] = 1;
    reply({ id: message.id, bytes }, [bytes.buffer]);
  } else reply({ id: message.id, n: message.bytes?.byteLength ?? -1 }, []);
}

if (parentPort)
  parentPort.on("message", (m) =>
    handle(m, (r, transfer) => parentPort.postMessage(r, transfer)),
  );
else
  process.parentPort.on("message", (event) => {
    const port = event.ports[0];
    port.on("message", (e) => handle(e.data, (r) => port.postMessage(r)));
    port.start();
  });
