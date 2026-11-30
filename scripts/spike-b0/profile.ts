/**
 * Spike B0's diagnosis: where a keystroke's time goes in a long document.
 * Opens one size in the staged Electron app (as `electron.ts` does), types
 * three warm-up keys, then records a CPU profile over 10 keys and a
 * timeline trace with style-invalidation tracking over the first focused
 * key, and prints the top functions per key and the largest style recalcs
 * with what invalidated them.
 *
 *   bun scripts/spike-b0/profile.ts [mib=8] [--cpuprofile out.cpuprofile]
 */
import { cpSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { _electron, type CDPSession } from "@playwright/test";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";

import {
  instrument,
  markStart,
  placeCaret,
  waitOpen,
  waitSettled,
} from "./measure";
import { onInterrupt, removeTempDir, tempDir } from "./report";
import { seedLibrary } from "./seed";

const ROOT = resolve(import.meta.dir, "../..");
const KEYS = 10;

type ProfileNode = {
  id: number;
  callFrame: {
    functionName: string;
    url: string;
    lineNumber: number;
    columnNumber: number;
  };
  children?: number[];
};
type TraceEvent = {
  name: string;
  ph: string;
  dur?: number;
  args?: {
    elementCount?: number;
    data?: { reason?: string; nodeName?: string };
  };
};

function topFunctions(profile: {
  nodes: ProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes)
    for (const c of n.children ?? []) parent.set(c, n.id);
  const time = new Map<number, number>();
  const samples = profile.samples ?? [];
  for (let i = 0; i < samples.length; i++)
    time.set(
      samples[i],
      (time.get(samples[i]) ?? 0) + (profile.timeDeltas?.[i] ?? 0),
    );
  const name = (n: ProfileNode) =>
    `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}`;
  const self = new Map<string, number>();
  const inclusive = new Map<string, number>();
  for (const [id, us] of time) {
    const node = byId.get(id);
    if (!node) continue;
    self.set(name(node), (self.get(name(node)) ?? 0) + us);
    const seen = new Set<string>();
    for (
      let at: number | undefined = id;
      at !== undefined;
      at = parent.get(at)
    ) {
      const key = name(byId.get(at) as ProfileNode);
      if (seen.has(key)) continue;
      seen.add(key);
      inclusive.set(key, (inclusive.get(key) ?? 0) + us);
    }
  }
  const top = (map: Map<string, number>, n: number) =>
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(
        ([k, us]) =>
          `${(us / 1000 / KEYS).toFixed(0).padStart(5)} ms/key  ${k}`,
      );
  return { self: top(self, 20), inclusive: top(inclusive, 40) };
}

async function trace(
  cdp: CDPSession,
  body: () => Promise<void>,
): Promise<TraceEvent[]> {
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", (e) => {
    events.push(...(e.value as unknown as TraceEvent[]));
  });
  const done = new Promise((resolve) =>
    cdp.once("Tracing.tracingComplete", resolve),
  );
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline.invalidationTracking",
      ],
    },
    transferMode: "ReportEvents",
  });
  await body();
  await cdp.send("Tracing.end");
  await done;
  return events;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const outAt = argv.indexOf("--cpuprofile");
  const sizeArg = argv.find(
    (arg, i) => !arg.startsWith("--") && i !== outAt + 1,
  );
  const mib = sizeArg === undefined ? 8 : Number(sizeArg);
  if (!Number.isFinite(mib) || mib <= 0)
    throw new Error(
      `the size must be a positive number of MiB, got ${sizeArg}`,
    );
  if (outAt >= 0 && !argv[outAt + 1])
    throw new Error("--cpuprofile needs a file path");
  const template = tempDir("tinydocy-b0-profile-");
  const library = Library.open({
    dir: join(template, "library"),
    host: createNodeHost(),
    openSqlite: openBunSqlite,
  });
  const doc = seedLibrary(library, [mib])[1];
  library.shutdown();
  const userData = tempDir("tinydocy-b0-profile-app-");
  cpSync(template, userData, { recursive: true });
  const app = await _electron.launch({
    executablePath: createRequire(join(ROOT, "package.json"))(
      "electron",
    ) as string,
    args: [join(ROOT, "dist/desktop-app")],
    env: {
      ...(process.env as Record<string, string>),
      TINYDOCY_USER_DATA: userData,
      TINYDOCY_HIDDEN: "1",
      TINYDOCY_EXTERNAL_OPEN: "log",
    },
  });
  const unregister = onInterrupt(() => app.process().kill("SIGKILL"));
  try {
    const page = await app.firstWindow();
    const row = page.locator(`[role="row"][data-key="doc:${doc.id}"]`);
    await row.waitFor({ timeout: 60_000 });
    await page.evaluate(instrument);
    await markStart(page);
    await row.click();
    const openMs = await waitOpen(page, doc.blocks);
    console.log(
      `open ${openMs.toFixed(0)} ms`,
      await waitSettled(page, openMs),
    );
    const cdp = await page.context().newCDPSession(page);

    // The end of the document: body text, as a writer adds to it.
    await placeCaret(page, "end");
    const events = await trace(cdp, async () => {
      await page.keyboard.type("w");
      await page.waitForTimeout(1500);
    });
    const recalcs = events
      .filter((e) => e.name === "UpdateLayoutTree" && (e.dur ?? 0) > 20_000)
      .map(
        (e) =>
          `${((e.dur ?? 0) / 1000).toFixed(0)} ms, ${e.args?.elementCount} elements`,
      );
    console.log(
      "\nstyle recalcs over 20 ms on the first focused key:",
      recalcs,
    );
    const why = new Map<string, number>();
    for (const e of events)
      if (
        e.name === "StyleInvalidatorInvalidationTracking" ||
        e.name === "StyleRecalcInvalidationTracking"
      ) {
        const d = e.args?.data ?? {};
        const key = `${d.reason ?? ""} ${d.nodeName ?? ""}`;
        why.set(key, (why.get(key) ?? 0) + 1);
      }
    console.log(
      [...why]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([k, n]) => `${String(n).padStart(6)}  ${k}`)
        .join("\n"),
    );

    for (let i = 0; i < 3; i++) {
      await page.keyboard.type("w");
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(2000);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
    for (let i = 0; i < KEYS; i++) {
      await page.keyboard.type("a");
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(3000);
    const { profile } = await cdp.send("Profiler.stop");
    if (outAt > 0) writeFileSync(argv[outAt + 1], JSON.stringify(profile));
    const top = topFunctions(profile as never);
    console.log(`\nself time per key (${KEYS} keys):\n${top.self.join("\n")}`);
    console.log(`\ninclusive time per key:\n${top.inclusive.join("\n")}`);
  } finally {
    const proc = app.process();
    await Promise.race([app.close().catch(() => {}), Bun.sleep(8000)]);
    if (proc.exitCode === null) proc.kill("SIGKILL");
    unregister();
    removeTempDir(userData);
    removeTempDir(template);
  }
}
