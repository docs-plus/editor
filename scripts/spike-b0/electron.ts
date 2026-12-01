/**
 * Spike B0 in the desktop app: the staged Electron app (Chromium inside,
 * the production desktop renderer, the storage worker on `node:sqlite`,
 * real IPC) over a library seeded before launch. Each trial launches the
 * app on a fresh copy of that library, waits for the Recent list, clicks
 * the document's row and measures, in the page, from the click:
 * open, settle, longest task, heap, typing (`measure.ts`), plus the
 * resident memory of main (which holds the storage worker) and the
 * renderer from `app.getAppMetrics()`.
 *
 *   bun run build:desktop && bun run build:desktop-app -- --flavor test
 *   bun scripts/spike-b0/electron.ts [--sizes 1,2,4,8,32] [--runs 5] [--out file.json]
 *
 * `B0_STAGE=<dir>` launches another staged app (to compare builds
 * round by round). `B0_SHOW=1` shows the windows; by default they stay hidden
 * (`TINYDOCY_HIDDEN=1`), and the runner checks that frames still run.
 */
import { cpSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { _electron } from "@playwright/test";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";

import {
  heap,
  instrument,
  markStart,
  type Trial,
  typing,
  waitOpen,
  waitSettled,
} from "./measure";
import {
  machine,
  median,
  onInterrupt,
  parseArgs,
  percentile,
  removeTempDir,
  summarize,
  tempDir,
} from "./report";
import { type Seeded, seedLibrary } from "./seed";

const ROOT = resolve(import.meta.dir, "../..");
/** The staged app; `B0_STAGE` measures another build (an A/B run). */
const STAGE = process.env.B0_STAGE ?? join(ROOT, "dist/desktop-app");
const ELECTRON = createRequire(join(ROOT, "package.json"))(
  "electron",
) as string;

type ElectronTrial = Trial & { mainMib: number; rendererMib: number };

async function trial(template: string, doc: Seeded): Promise<ElectronTrial> {
  const userData = tempDir("tinydocy-b0-app-");
  cpSync(template, userData, { recursive: true });
  const app = await _electron.launch({
    executablePath: ELECTRON,
    args: [STAGE],
    env: {
      ...(process.env as Record<string, string>),
      TINYDOCY_USER_DATA: userData,
      TINYDOCY_EXTERNAL_OPEN: "log",
      ...(process.env.B0_SHOW === "1" ? {} : { TINYDOCY_HIDDEN: "1" }),
    },
    timeout: 60_000,
  });
  const unregister = onInterrupt(() => app.process().kill("SIGKILL"));
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 820);
    });
    const row = page.locator(`[role="row"][data-key="doc:${doc.id}"]`);
    await row.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1000);
    await page.evaluate(instrument);
    await markStart(page);
    await row.click();
    const openMs = await waitOpen(page, doc.blocks);
    const settled = await waitSettled(page, openMs);
    const cdp = await page.context().newCDPSession(page);
    const memory = await heap(cdp);
    const metrics = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((m) => ({
        type: m.type,
        kib: m.memory.workingSetSize,
      })),
    );
    const keys = await typing(page, "end");
    const titleKeys = await typing(page, "title");
    const kib = (type: string) =>
      metrics.filter((m) => m.type === type).reduce((sum, m) => sum + m.kib, 0);
    return {
      openMs,
      ...settled,
      ...memory,
      keys,
      titleKeys,
      mainMib: kib("Browser") / 1024,
      rendererMib: kib("Tab") / 1024,
    };
  } finally {
    const proc = app.process();
    await Promise.race([app.close().catch(() => {}), Bun.sleep(10_000)]);
    if (proc.exitCode === null) proc.kill("SIGKILL");
    unregister();
    removeTempDir(userData);
  }
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const template = tempDir("tinydocy-b0-template-");
  const library = Library.open({
    dir: join(template, "library"),
    host: createNodeHost(),
    openSqlite: openBunSqlite,
  });
  const docs = seedLibrary(library, args.sizes);
  library.shutdown();
  const trials = new Map<string, ElectronTrial[]>(docs.map((d) => [d.id, []]));
  try {
    for (let round = 0; round < args.runs; round++)
      for (const doc of docs) {
        const result = await trial(template, doc);
        trials.get(doc.id)?.push(result);
        console.error(
          `round ${round + 1} ${doc.title}: open ${result.openMs.toFixed(0)} ms, settle ${result.settleMs.toFixed(0)} ms, longest ${result.longestTaskMs.toFixed(0)} ms, heap ${result.heapMib.toFixed(0)} MiB, keys p95 end ${percentile(result.keys, 95).toFixed(1)} ms, title ${percentile(result.titleKeys, 95).toFixed(1)} ms`,
        );
        if (process.env.B0_DEBUG === "1")
          console.error(
            `  end: ${result.keys.map((k) => k.toFixed(0)).join(" ")}\n  title: ${result.titleKeys.map((k) => k.toFixed(0)).join(" ")}`,
          );
      }
  } finally {
    removeTempDir(template);
  }
  const results = docs.map((doc) =>
    summarize(doc, trials.get(doc.id) ?? [], (runs) => ({
      mainMib: median(runs.map((t) => t.mainMib)),
      rendererMib: median(runs.map((t) => t.rendererMib)),
    })),
  );
  console.log(JSON.stringify(results, null, 2));
  const electronVersion = (
    JSON.parse(
      await Bun.file(join(ROOT, "node_modules/electron/package.json")).text(),
    ) as {
      version: string;
    }
  ).version;
  if (args.out)
    writeFileSync(
      args.out,
      `${JSON.stringify({ machine: machine(), electron: electronVersion, hidden: process.env.B0_SHOW !== "1", runs: args.runs, results }, null, 2)}\n`,
    );
}
