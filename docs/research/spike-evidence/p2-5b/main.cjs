// P2.5b transport probe (docs/research/2026-11-30-p2-5b-storage-port.md).
//   node_modules/.bin/electron docs/research/spike-evidence/p2-5b/main.cjs "$TMPDIR/p2-5b.json"
// The JSON goes only where the argument points (print-only without one).
// Times a load (worker → renderer) and a compact (renderer → worker) of
// 1–64 MiB over three paths, and how long main's event loop stalls:
//   invoke  – today: ipcRenderer.invoke → ipcMain.handle → worker_thread
//   relay   – a MessageChannelMain port whose main end hands each message
//             to the worker_thread (a MessagePortMain can't be transferred
//             to a worker_thread: "Found invalid value in transferList")
//   utility – the renderer's port goes straight to a utility process
// Main's stall: the largest gap of a 1 ms timer on main during the call.
const { app, BrowserWindow, ipcMain, MessageChannelMain, utilityProcess } = require("electron");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Worker } = require("node:worker_threads");

const SIZES_MIB = [1, 8, 32, 64];
const TRIALS = 20;
const WARMUP = 3;

// A throwaway Chromium profile, so nothing lands in the user's
// Application Support / AppData folder; removed on quit.
const profile = mkdtempSync(join(tmpdir(), "p2-5b-"));
app.setPath("userData", profile);
// Removed when the process exits. Chromium may still write a few small
// files there after that (Session Storage); the OS clears its temp folder.
process.on("exit", () => rmSync(profile, { recursive: true, force: true }));

app.whenReady().then(async () => {
  // Can a MessagePortMain go to a worker_thread? (expected: no)
  let portToWorker;
  try {
    const probe = new Worker("", { eval: true });
    probe.postMessage(null, [new MessageChannelMain().port1]);
    portToWorker = "transferred";
    await probe.terminate();
  } catch (error) {
    portToWorker = `refused: ${error.message}`;
  }

  const worker = new Worker(join(__dirname, "worker.cjs"));
  const pending = new Map();
  let nextId = 1;
  worker.on("message", (m) => {
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  const toWorker = (message) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      worker.postMessage({ ...message, id }, message.bytes ? [message.bytes.buffer] : []);
    });
  ipcMain.handle("call", async (_event, message) => {
    const reply = await toWorker(message);
    return reply.bytes ?? reply.n;
  });

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      // An in-memory session: nothing of the page is written to disk.
      partition: "p2-5b-probe",
    },
  });
  await win.loadURL("data:text/html,<p>probe</p>");

  let relayNullData = 0;
  const relay = new MessageChannelMain();
  relay.port1.on("message", async (event) => {
    if (!event.data) {
      relayNullData++;
      return;
    }
    const { id, ...message } = event.data;
    const reply = await toWorker(message);
    relay.port1.postMessage({ ...reply, id });
  });
  relay.port1.start();
  win.webContents.postMessage("port", "relay", [relay.port2]);

  const child = utilityProcess.fork(join(__dirname, "worker.cjs"));
  const direct = new MessageChannelMain();
  child.postMessage(null, [direct.port1]);
  win.webContents.postMessage("port", "utility", [direct.port2]);
  while (!(await win.webContents.executeJavaScript("probe.ready()")))
    await new Promise((r) => setTimeout(r, 20));

  let last = performance.now();
  let maxGap = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last - 1);
    last = now;
  }, 1);

  const run = (arm, op, size, transfer) =>
    win.webContents.executeJavaScript(
      `probe.run(${JSON.stringify(arm)}, ${JSON.stringify(op)}, ${size}, ${transfer}).catch((e) => ({ ms: -1, ok: false, error: String(e) }))`,
    );

  // Does an ArrayBuffer transferred into a port survive? (one small call each)
  const transfer = {
    relay: await run("relay", "compact", 1024, true),
    utility: await run("utility", "compact", 1024, true),
    relayNullData,
  };

  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const rows = [];
  for (const op of ["load", "compact"])
    for (const mib of SIZES_MIB)
      for (const arm of ["invoke", "relay", "utility"]) {
        const gaps = [];
        const trips = [];
        let failed = 0;
        for (let trial = 0; trial < TRIALS + WARMUP; trial++) {
          await new Promise((r) => setTimeout(r, 30));
          maxGap = 0;
          last = performance.now();
          const result = await run(arm, op, mib * 1024 * 1024, false);
          if (!result.ok) failed++;
          if (trial < WARMUP) continue;
          gaps.push(maxGap);
          trips.push(result.ms);
        }
        const round = (n) => Math.round(n * 10) / 10;
        rows.push({
          op,
          mib,
          arm,
          roundTripMedianMs: round(median(trips)),
          mainStallMedianMs: round(median(gaps)),
          mainStallMaxMs: round(Math.max(...gaps)),
          failed,
        });
      }
  clearInterval(ticker);
  const report = {
    electron: process.versions.electron,
    platform: `${process.platform}-${process.arch}`,
    cpus: require("node:os").cpus()[0]?.model,
    trials: TRIALS,
    portToWorker,
    transfer,
    rows,
  };
  console.table(rows);
  console.log(JSON.stringify({ portToWorker, transfer }));
  if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(report, null, 2)}\n`);
  child.kill();
  app.quit();
});
