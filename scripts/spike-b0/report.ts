/**
 * Spike B0's shared bits: arguments, medians, the machine record, and
 * clean-up on Ctrl+C (temp libraries and child processes).
 */
import { mkdtempSync, rmSync } from "node:fs";
import {
  arch,
  cpus,
  loadavg,
  platform,
  release,
  tmpdir,
  totalmem,
} from "node:os";
import { join } from "node:path";

export type Args = { sizes: number[]; runs: number; out: string | null };

export function parseArgs(argv: readonly string[]): Args {
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    sizes: (value("sizes") ?? "1,2,4,8,32").split(",").map(Number),
    runs: Number(value("runs") ?? 5),
    out: value("out") ?? null,
  };
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ];
}

export function machine() {
  return {
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model ?? "unknown",
    cores: cpus().length,
    memoryGiB: Math.round(totalmem() / 1024 ** 3),
    loadAverage: loadavg().map((n) => Math.round(n * 10) / 10),
    bun: Bun.version,
    date: new Date().toISOString(),
  };
}

type TrialLike = {
  openMs: number;
  settleMs: number;
  longestTaskMs: number;
  heapMib: number;
  domNodes: number;
  keys: number[];
  titleKeys: number[];
};

function keyStats(prefix: string, pooled: number[], perRound: number[][]) {
  return {
    [`${prefix}P50Ms`]: pooled.length ? percentile(pooled, 50) : null,
    [`${prefix}P95Ms`]: pooled.length ? percentile(pooled, 95) : null,
    [`${prefix}MaxMs`]: pooled.length ? Math.max(...pooled) : null,
    // Per-round p95, so one slow round can't hide in the pool.
    [`${prefix}P95MedianMs`]: median(
      perRound.map((keys) => percentile(keys, 95)),
    ),
  };
}

/** Medians over rounds; key latencies (end and title) pooled and per round. */
export function summarize<T extends TrialLike>(
  doc: { mib: number; stateBytes: number; blocks: number; headings: number },
  runs: readonly T[],
  extra: (runs: readonly T[]) => Record<string, number> = () => ({}),
) {
  const of = (key: keyof TrialLike) =>
    median(runs.map((t) => t[key] as number));
  const keys = runs.flatMap((t) => t.keys);
  return {
    mib: doc.mib,
    stateBytes: doc.stateBytes,
    headings: doc.headings,
    blocks: doc.blocks,
    rounds: runs.length,
    openMs: of("openMs"),
    openRangeMs: [
      Math.min(...runs.map((t) => t.openMs)),
      Math.max(...runs.map((t) => t.openMs)),
    ],
    settleMs: of("settleMs"),
    longestTaskMs: of("longestTaskMs"),
    heapMib: of("heapMib"),
    domNodes: of("domNodes"),
    ...keyStats(
      "key",
      keys,
      runs.map((t) => t.keys),
    ),
    ...keyStats(
      "titleKey",
      runs.flatMap((t) => t.titleKeys),
      runs.map((t) => t.titleKeys),
    ),
    ...extra(runs),
  };
}

const tempDirs = new Set<string>();
const onExit = new Set<() => void>();
let trapped = false;

function trapInterrupts(): void {
  if (trapped) return;
  trapped = true;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      for (const stop of onExit) {
        try {
          stop();
        } catch {
          // Best effort: the process is going away.
        }
      }
      for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
      process.exit(130);
    });
}

/** A temp directory that is removed on Ctrl+C too. */
export function tempDir(prefix: string): string {
  trapInterrupts();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  tempDirs.delete(dir);
}

/** Runs `stop` on Ctrl+C (a child process to kill); returns the unregister. */
export function onInterrupt(stop: () => void): () => void {
  trapInterrupts();
  onExit.add(stop);
  return () => {
    onExit.delete(stop);
  };
}
