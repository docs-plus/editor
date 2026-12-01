/**
 * Spike B0 in plain Chromium: the web app's production build in
 * Playwright's Chromium, opening the same long documents from a local
 * Hocus (seeded straight into its SQLite `documents` table). The editor,
 * outline and Yjs stack are the desktop's; the transport is the sync
 * socket instead of IPC. Sizes stop at the web library's 8 MiB cap (§5.1).
 *
 * Per trial: a fresh context opens `/` with the document as the active
 * tab and measures, in the page, from navigation start (the app's own
 * start-up is in every number; the baseline document shows it): open,
 * settle, longest task, heap, typing (`measure.ts`).
 *
 *   NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:4591 bun run build
 *   bun scripts/spike-b0/web.ts [--sizes 1,2,4,8] [--runs 3] [--out file.json]
 *
 * `B0_PORT` (default 4590) serves `next start`; Hocus takes the next port.
 * The build bakes the Hocus URL in: a different `B0_PORT` needs a rebuild
 * with `NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:<B0_PORT + 1>`.
 * Every request to another host is aborted, so nothing leaves the machine.
 */

import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Browser, chromium } from "@playwright/test";

import { DOCUMENTS_SCHEMA } from "@/lib/hocus-persistence";

import { generateLongDocument, targetBytes } from "./long-document";
import {
  heap,
  instrument,
  type Trial,
  typing,
  waitOpen,
  waitSettled,
} from "./measure";
import {
  machine,
  onInterrupt,
  parseArgs,
  percentile,
  removeTempDir,
  summarize,
  tempDir,
} from "./report";

const PORT = Number(process.env.B0_PORT ?? 4590);
const HOCUS_PORT = PORT + 1;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOCUS_URL = `ws://127.0.0.1:${HOCUS_PORT}`;

/** Resolves once `url` answers anything over HTTP (Hocus answers a plain GET too). */
async function waitForServer(url: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error(`${url} did not start`);
      await Bun.sleep(200);
    }
  }
}

type WebDoc = {
  id: string;
  mib: number;
  blocks: number;
  headings: number;
  stateBytes: number;
};

function seed(dbPath: string, sizes: readonly number[]): WebDoc[] {
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(DOCUMENTS_SCHEMA);
  const insert = db.prepare(
    'INSERT INTO "documents" ("name", "data") VALUES (?, ?)',
  );
  const docs: WebDoc[] = [];
  for (const mib of [0, ...sizes]) {
    const long = generateLongDocument(mib === 0 ? 16 * 1024 : targetBytes(mib));
    const id = mib === 0 ? "b0-base" : `b0-${mib}m`;
    insert.run(id, long.state);
    docs.push({
      id,
      mib,
      blocks: long.blocks,
      headings: long.headings,
      stateBytes: long.state.byteLength,
    });
  }
  db.close();
  return docs;
}

async function trial(browser: Browser, doc: WebDoc, n: number): Promise<Trial> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    serviceWorkers: "block",
  });
  await context.route(
    (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
    (route) => route.abort(),
  );
  const page = await context.newPage();
  try {
    await page.addInitScript(
      ({ hocus, tabsDoc, state }) => {
        const w = window as unknown as Record<string, unknown>;
        w.__HOCUS_URL = hocus;
        w.__GLOBAL_TABS_DOC = tabsDoc;
        localStorage.setItem("tinydocy-tabs", JSON.stringify(state));
      },
      {
        hocus: HOCUS_URL,
        tabsDoc: `global-tabs-b0-${doc.id}-${n}-${Date.now()}`,
        state: {
          tabs: [
            { id: "playground", title: "Playground", createdAt: 0 },
            { id: doc.id, title: doc.id, createdAt: Date.now() },
          ],
          activeTabId: doc.id,
        },
      },
    );
    await page.addInitScript(instrument);
    await page.goto(`${ORIGIN}/`);
    const openMs = await waitOpen(page, doc.blocks);
    const settled = await waitSettled(page, openMs);
    const cdp = await context.newCDPSession(page);
    const memory = await heap(cdp);
    const keys = await typing(page, "end");
    const titleKeys = await typing(page, "title");
    return { openMs, ...settled, ...memory, keys, titleKeys };
  } finally {
    await context.close();
  }
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const sizes = args.sizes.filter((mib) => mib <= 8);
  const dir = tempDir("tinydocy-b0-web-");
  const dbPath = join(dir, "db.sqlite");
  const docs = seed(dbPath, sizes);
  // `instrument` starts `t0` at 0: times run from navigation start.
  const env = { ...(process.env as Record<string, string>) };
  const hocus = Bun.spawn(["bun", "run", "hocus"], {
    env: {
      ...env,
      HOCUS_PORT: String(HOCUS_PORT),
      DB_PATH: dbPath,
      MAX_DOC_SIZE_BYTES: String(64 * 1024 * 1024),
      HOCUS_ALLOW_ISOLATED_TABS_DOCS: "1",
      HOCUS_THROTTLE: "0",
      HOCUS_ALLOWED_ORIGINS: ORIGIN,
      WS_CONNECTION_LIMIT: "200",
      WS_SOCKETS_PER_IP: "600",
      WS_UPGRADE_RATE_LIMIT: "6000",
      DOC_CREATION_RATE_LIMIT: "2000",
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  const next = Bun.spawn(
    ["bun", "next", "start", "-p", String(PORT), "-H", "127.0.0.1"],
    {
      env: { ...env, DB_PATH: dbPath },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  onInterrupt(() => {
    next.kill();
    hocus.kill();
  });
  await Promise.all([
    waitForServer(ORIGIN),
    waitForServer(`http://127.0.0.1:${HOCUS_PORT}`),
  ]);
  const browser = await chromium.launch();
  const trials = new Map<string, Trial[]>(docs.map((d) => [d.id, []]));
  try {
    for (let round = 0; round < args.runs; round++)
      for (const doc of docs) {
        const result = await trial(browser, doc, round);
        trials.get(doc.id)?.push(result);
        console.error(
          `round ${round + 1} ${doc.id}: open ${result.openMs.toFixed(0)} ms, settle ${result.settleMs.toFixed(0)} ms, longest ${result.longestTaskMs.toFixed(0)} ms, heap ${result.heapMib.toFixed(0)} MiB, keys p95 end ${percentile(result.keys, 95).toFixed(1)} ms, title ${percentile(result.titleKeys, 95).toFixed(1)} ms`,
        );
        if (process.env.B0_DEBUG === "1")
          console.error(
            `  end: ${result.keys.map((k) => k.toFixed(0)).join(" ")}\n  title: ${result.titleKeys.map((k) => k.toFixed(0)).join(" ")}`,
          );
      }
  } finally {
    const version = browser.version();
    await browser.close().catch(() => {});
    next.kill();
    hocus.kill();
    await Promise.all([next.exited, hocus.exited]);
    removeTempDir(dir);
    const results = docs.map((doc) => summarize(doc, trials.get(doc.id) ?? []));
    console.log(JSON.stringify(results, null, 2));
    if (args.out)
      writeFileSync(
        args.out,
        `${JSON.stringify({ machine: machine(), chromium: version, runs: args.runs, results }, null, 2)}\n`,
      );
  }
}
