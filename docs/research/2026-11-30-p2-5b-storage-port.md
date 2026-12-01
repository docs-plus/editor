# P2.5b: a direct renderer-to-storage port, measured before building

Date: 2026-11-30. Plan row: P2.5b in the [offline data-model revision](../superpowers/specs/2026-11-22-offline-data-model-revision.md) §7.1 ("Direct renderer↔storage-worker `MessageChannelMain` port for loads, compaction and derive"; exit: "S5 runner→renderer latency re-measured with no main-thread stall in the path").
Probe: [`spike-evidence/p2-5b/`](spike-evidence/p2-5b/) (`main.cjs`, `preload.cjs`, `worker.cjs`). Raw results: `spike-evidence/p2-5b/m5max-local.json` (the probe) and `t22-m5max-local.json` (T22).

## Recommendation

**Don't build P2.5b as written. Keep the `client.ts` path. Whether the storage worker should move into a utility process (option B below) is an owner decision that turns on one number: a 32 MiB compaction, the desktop document cap, stalls main for 15 ms median today, over S5's 8 ms event-loop rule.**

Three facts decide it:

1. **A `MessagePortMain` can't reach the storage worker.** Electron 45 refuses one in a `worker_thread`'s transfer list (`Found invalid value in transferList`), and a `worker_thread` in main gets no Electron modules (`require("electron").MessageChannelMain` is `undefined` there). A renderer's port can end only on main's own thread or in a utility process. D-A1 put the storage worker in a `worker_thread` and ruled out both a storage `utilityProcess` and a MessagePort hand-off, so the row's premise doesn't hold.
2. **A port that ends on main is worse than today's IPC.** Main has to take each message off the port and hand it to the worker, which is the same work `ipcMain.handle` does, plus one more structured clone. Measured, it stalls main as long or longer than `invoke` (an 8 MiB load: 1.8 ms median against 1.1 ms; 64 MiB: 17.5 ms against 9.3 ms), and every round trip is slower. A port also can't move bytes: a message that transfers an `ArrayBuffer` arrives with `data: null`, on main and in a utility process alike, so every byte is copied.
3. **Today's hop is small for ordinary documents and over budget only near the cap.** A desktop document may grow to 32 MiB (`DOC_CAP_BYTES`, D-O3), and the derive queue loads a whole document, so 32 MiB is the largest payload either path carries. Images live in the asset store, so 8 MiB is already a large text document. At 8 MiB today's path stalls main for 1.1 ms (a load) and 2.4 ms (a compaction), median. At 32 MiB it stalls main 4.5 ms for a load and **15.1 ms median, 45 ms worst, for a compaction**, above S5's rule (event-loop p99 ≤ 8 ms). The 86–664 ms stalls that S5 reported, and that the Transport paragraph cites, came from fsync commits running on main's own thread. The storage worker already removed those. They were never the IPC hop.

Only a utility process takes main out of the path (main stalls ≤ 2 ms median at every size up to 64 MiB). The cost is moving the whole storage worker into its own process, which reverses D-A1. Its round trips are also slower than today's (a 64 MiB load: 35 ms against 20 ms, from two cross-process copies and no transfer), and any write left on IPC crosses one more process.

## Options for the owner

| | What | Main's stall, median: 8 MiB load / compact | 32 MiB load / compact (the cap) | Cost | Verdict |
|---|---|---|---|---|---|
| **A** | Keep the `client.ts` path (today) | 1.1 / 2.4 ms | 4.5 / 15.1 ms (compact max 45 ms) | none | **Recommended,** if the owner accepts a 15–45 ms stall on main when a document near the 32 MiB cap compacts (on idle, never mid-keystroke). Close P2.5b as measured. Reopen it if a Windows run of this probe or T22 shows the hop in the typing p95. |
| **B** | Move the storage worker into a `utilityProcess`, and give each window a port to it | 0.5 / 0.9 ms | 1.0 / 1.1 ms | Reverses D-A1. One more process (≈ 30–50 MB). The worker host, supervisor, quit flush, crash restart, lock `pid` and soak tracing all change. Slower round trips. About a week, plus Windows and Linux runs. | If the owner wants main within S5's 8 ms rule at the cap, or A's numbers fail on owner hardware. |
| **C** | A `MessageChannelMain` port that main relays to the `worker_thread` | 1.8 / 3.2 ms | 8.0 / 12.7 ms | All of the security work below, for no gain | **Rejected:** loads measured worse than A, and its compaction stall at the cap still breaks the 8 ms rule. |

A cheaper middle path, not measured here: cap the compaction payload instead of moving the worker (compact in slices, or skip renderer compaction above some size and let the worker merge rows on idle). That would keep main under 8 ms without a new process. It changes D-A3, so it is also the owner's call.

### What B would have to keep (the security model)

These are the requirements this task set. A port must keep every guarantee main enforces today. B can keep them only by moving each check into the utility process, or by keeping it in main as a broker for control calls only:

- **Who is calling.** Main mints one port per window page (`MessageChannelMain`) and sends the utility process the other end, together with `{ owner: "w<id>", generation }`. The renderer never names its owner. A port is bound to one page, and a reload or crash closes it and mints a new generation (`forgetWindow`). Every claim, lock and grant of the old page is released in the utility process when its port closes, as #205 did for IPC.
- **Authorisation.** The engine already claims a document at `load`, refuses a second window's load with `already_open`, and checks the owner on `append`, `compact`, `close` and `recountAssets`. What lives only in main is the window side: its registry routes `doc.rename` and focuses the window that holds a document. Under B, main would learn of claims and releases from the utility process instead of making them, and keep that routing. `derive.put` accepts only a document handed to that same port by `nextDerive`, or one it holds open (SEC-003). The grant set and the one-queue lease move with the port.
- **Budget.** `WindowWork` (`LIBRARY_BUDGET_*`, `DERIVE_BUDGET_*`) runs per owner in the utility process, priced from the worker's own `ms` as today.
- **Validation.** The utility process runs the same guards from `desktop/shared/ipc-contract.ts`. They are dependency-free, so nothing is duplicated. The preload only forwards the port to the page (`window.postMessage(…, [port])`) and exposes no Node API.
- **Fallback.** Every channel stays on IPC as it is. The port carries only `doc.open`, `doc.compact` and `derive.next`/`derive.put`, so a page that has no port yet (or one closed by a reset) keeps working.

## Measurements

Apple M5 Max, macOS, Electron 45.3.2, 20 trials after 3 warm-ups, one arm after another for each size. **The machine was shared with 11 other worktrees building and testing** (load average 11–35 during the run), so treat the absolute numbers as upper bounds. The ordering between arms held in an earlier, shorter run (12 trials).

Each call is timed in the renderer, from the request to its reply. Main's stall is the largest gap of a 1 ms timer on main during the call.

**Load (worker → renderer):**

| Size | Path | Round trip, median | Main's stall, median | Main's stall, max |
|---|---|---|---|---|
| 1 MiB | invoke (today) | 0.7 ms | 0 ms | 0.6 ms |
| | relay (C) | 1.0 | 0 | 0.5 |
| | utility (B) | 0.9 | 0 | 0.7 |
| 8 MiB | invoke (today) | 3.6 | 1.1 | 5.7 |
| | relay (C) | 4.9 | 1.8 | 4.5 |
| | utility (B) | 4.4 | 0.5 | 1.6 |
| 32 MiB | invoke (today) | 10.1 | 4.5 | 8.1 |
| | relay (C) | 18.2 | 8.0 | 13.5 |
| | utility (B) | 21.1 | 1.0 | 11.6 |
| 64 MiB | invoke (today) | 20.0 | 9.3 | 23.2 |
| | relay (C) | 37.3 | 17.5 | 61.7 |
| | utility (B) | 35.0 | 1.9 | 9.2 |

**Compaction (renderer → worker):**

| Size | Path | Round trip, median | Main's stall, median | Main's stall, max |
|---|---|---|---|---|
| 1 MiB | invoke (today) | 0.8 ms | 0 ms | 0.5 ms |
| | relay (C) | 1.0 | 0.1 | 0.7 |
| | utility (B) | 0.8 | 0 | 0.6 |
| 8 MiB | invoke (today) | 4.7 | 2.4 | 25.7 |
| | relay (C) | 6.4 | 3.2 | 5.5 |
| | utility (B) | 6.0 | 0.9 | 2.8 |
| 32 MiB | invoke (today) | 22.0 | 15.1 | 45.4 |
| | relay (C) | 22.5 | 12.7 | 16.9 |
| | utility (B) | 24.8 | 1.1 | 6.7 |
| 64 MiB | invoke (today) | 52.2 | 39.0 | 91.6 |
| | relay (C) | 74.1 | 27.0 | 35.9 |
| | utility (B) | 81.3 | 1.8 | 23.3 |

Reading them:

- Up to 8 MiB, today's path costs main about 1–2.5 ms per call, median. A key that lands during it waits that long. A compaction runs on idle, and the derive queue takes one document per 250 ms while the app is focused.
- At the 32 MiB cap, an `invoke` compaction stalls main for 15 ms median and 45 ms at worst, over S5's 8 ms rule. A load at the cap stalls it for 4.5 ms. Only B, or a smaller compaction payload, removes that. A document that large is rare, because images live in the asset store. The 64 MiB rows are past the cap; they show the trend only.
- C's compaction stalls are lower than `invoke`'s at 32–64 MiB, but its loads are about twice as bad and its round trips are slower everywhere. C is not a cheaper B.

## T22 over today's path

T22 (`tests/electron/derive-typing.spec.ts`, `T22_TYPING=1`) types 400 keys into an open document while the derive queue drains 1,000 stale documents over today's IPC. Every load and derive write crosses main. Same machine and load as above:

| Mode | Typing p95, median of 3 rounds | Ratio to `idle` |
|---|---|---|
| `idle` (library already derived) | 2.88 ms | — |
| `draining-focused` (one document per 250 ms) | 2.71 ms | 0.94 |
| `draining` (unthrottled) | 2.54 ms | 0.88 |
| `idle-control` (noise floor) | 2.62 ms | 0.91 |

The queue derived 14–72 documents during each run. Draining is within the noise floor, well under T20's ≤ 1.10 mark, so derive traffic crossing main doesn't show in typing today. The third round ran while the machine's load spiked (p95 5–12 ms in every mode), and the median absorbs it. T22's documents are small (`library-10k-linked`), so this run covers the queue's call rate. The tables above cover payload size.

## How to run

```sh
node_modules/.bin/electron docs/research/spike-evidence/p2-5b/main.cjs "$TMPDIR/p2-5b.json"
```

It needs no build. It runs with an in-memory session and a throwaway Chromium profile in the temp folder (removed at exit; Chromium may leave a few small files there, which the OS clears), and writes the JSON only where you point it. A Windows run on owner hardware, with Defender on, is the one that could change the recommendation (S5's verdict machines).
