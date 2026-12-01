// Sandboxed preload: keeps both ports in the isolated world and exposes
// one `run(arm, op, size, transfer)` that times a round trip.
const { contextBridge, ipcRenderer } = require("electron");

const ports = {};
ipcRenderer.on("port", (event, name) => {
  ports[name] = event.ports[0];
  ports[name].start();
});

let next = 1;
function viaPort(name, message, transfer) {
  return new Promise((resolve, reject) => {
    const port = ports[name];
    const id = next++;
    const timer = setTimeout(() => reject(new Error("no reply")), 5000);
    const on = (event) => {
      if (event.data?.id !== id) return;
      clearTimeout(timer);
      port.removeEventListener("message", on);
      resolve(event.data);
    };
    port.addEventListener("message", on);
    port.postMessage({ ...message, id }, transfer);
  });
}

contextBridge.exposeInMainWorld("probe", {
  ready: () => Boolean(ports.relay && ports.utility),
  async run(arm, op, size, transfer) {
    const bytes = op === "compact" ? new Uint8Array(size) : undefined;
    const message = bytes ? { op, bytes } : { op, size };
    const started = performance.now();
    let reply;
    if (arm === "invoke") reply = await ipcRenderer.invoke("call", message);
    else
      reply = await viaPort(arm, message, transfer && bytes ? [bytes.buffer] : []);
    const ms = performance.now() - started;
    const got = op === "load" ? (reply.bytes ?? reply).byteLength : (reply.n ?? reply);
    return { ms, ok: got === size };
  },
});
