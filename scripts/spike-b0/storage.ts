/**
 * Spike B0, storage side: the desktop storage engine (format 2, on
 * `bun:sqlite`; the app runs the same engine on `node:sqlite` in a worker)
 * with a long document at each size. It measures, as medians of `--runs`
 * repetitions:
 *
 * - **write:** the state as one `restore` append, then 200 typing rows;
 * - **load:** `Library.load` after reopening the library (snapshot plus
 *   rows, the bytes a window's `doc.open` gets);
 * - **stateOf:** the merged state, the export and backup read path;
 * - **encode:** `Y.encodeStateAsUpdate` of the open document (the
 *   renderer half of `batcher.compact`, here on JavaScriptCore, not V8);
 * - **compact:** `Library.compact` with its I10 dominance check;
 * - **peakRss:** the process's largest resident memory seen after load,
 *   `stateOf` and compact (absolute; the generator's copy included).
 *
 *   bun scripts/spike-b0/storage.ts [--sizes 1,2,4,8,32] [--runs 5] [--out file.json]
 */
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

import { generateLongDocument, MIB, targetBytes } from "./long-document";
import { machine, median, parseArgs, removeTempDir, tempDir } from "./report";

const OWNER = "b0";
const TYPING_ROWS = 200;

function open(dir: string): Library {
  // The app's defaults: WAL, synchronous FULL, F_FULLFSYNC on macOS.
  return Library.open({
    dir,
    host: createNodeHost(),
    openSqlite: openBunSqlite,
  });
}

function typingRows(state: Uint8Array): Uint8Array[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const rows: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => rows.push(update));
  const fragment = doc.getXmlFragment(EDITOR_FRAGMENT_NAME);
  // The last paragraph: typing at the end of the document.
  let target: Y.XmlText | null = null;
  for (let i = fragment.length - 1; i >= 0 && !target; i--) {
    const node = fragment.get(i);
    if (node instanceof Y.XmlElement && node.nodeName === "paragraph") {
      const first = node.get(0);
      if (first instanceof Y.XmlText) target = first;
    }
  }
  for (let i = 0; i < TYPING_ROWS && target; i++)
    target.insert(target.length, "x");
  doc.destroy();
  return rows;
}

const time = <T>(fn: () => T): [T, number] => {
  const start = performance.now();
  const value = fn();
  return [value, performance.now() - start];
};

export type StorageResult = {
  mib: number;
  stateBytes: number;
  headings: number;
  links: number;
  threads: number;
  fileBytes: number;
  writeMs: number;
  loadMs: number;
  loadBytes: number;
  stateOfMs: number;
  encodeMs: number;
  compactMs: number;
  peakRssMib: number;
};

async function measure(mib: number, runs: number): Promise<StorageResult> {
  const docState = generateLongDocument(targetBytes(mib));
  const rows = typingRows(docState.state);
  const samples: Omit<
    StorageResult,
    "mib" | "stateBytes" | "headings" | "links" | "threads"
  >[] = [];
  for (let run = 0; run < runs; run++) {
    // Yield, so Ctrl+C can run its clean-up between runs.
    await Bun.sleep(0);
    const dir = tempDir("tinydocy-b0-");
    try {
      let library = open(dir);
      const { id } = library.createDoc({ title: "Long" });
      library.load(id, OWNER);
      const [, writeMs] = time(() => {
        library.append(id, OWNER, {
          origin: "restore",
          update: docState.state,
        });
        for (const update of rows)
          library.append(id, OWNER, { origin: "local", update });
      });
      library.shutdown();

      Bun.gc(true);
      let peak = 0;
      const sample = () => {
        peak = Math.max(peak, process.memoryUsage().rss);
      };
      library = open(dir);
      const [loaded, loadMs] = time(() => library.load(id, OWNER));
      sample();
      const loadBytes =
        (loaded.snapshot?.byteLength ?? 0) +
        loaded.updates.reduce((sum, u) => sum + u.byteLength, 0);
      const [, stateOfMs] = time(() => library.stateOf(id));
      sample();

      const doc = new Y.Doc();
      if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
      for (const row of loaded.updates) Y.applyUpdate(doc, row);
      const [state, encodeMs] = time(() => Y.encodeStateAsUpdate(doc));
      const upTo = loaded.maxSeq;
      const [, compactMs] = time(() => library.compact(id, OWNER, state, upTo));
      sample();
      doc.destroy();
      library.shutdown();
      samples.push({
        fileBytes: statSync(join(dir, "library.sqlite")).size,
        writeMs,
        loadMs,
        loadBytes,
        stateOfMs,
        encodeMs,
        compactMs,
        peakRssMib: peak / MIB,
      });
    } finally {
      removeTempDir(dir);
    }
  }
  const pick = (key: keyof (typeof samples)[number]) =>
    median(samples.map((s) => s[key]));
  return {
    mib,
    stateBytes: docState.state.byteLength,
    headings: docState.headings,
    links: docState.links,
    threads: docState.threads,
    fileBytes: pick("fileBytes"),
    writeMs: pick("writeMs"),
    loadMs: pick("loadMs"),
    loadBytes: pick("loadBytes"),
    stateOfMs: pick("stateOfMs"),
    encodeMs: pick("encodeMs"),
    compactMs: pick("compactMs"),
    peakRssMib: pick("peakRssMib"),
  };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const results: StorageResult[] = [];
  for (const mib of args.sizes) {
    const result = await measure(mib, args.runs);
    results.push(result);
    console.log(JSON.stringify(result));
  }
  if (args.out)
    writeFileSync(
      args.out,
      `${JSON.stringify({ machine: machine(), runs: args.runs, results }, null, 2)}\n`,
    );
}
