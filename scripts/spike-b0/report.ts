/** Spike B0's shared bits: arguments, medians and the machine record. */
import { arch, cpus, loadavg, platform, release, totalmem } from "node:os";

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
};

/** Medians over rounds; key latencies pooled and per round. */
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
    keyP50Ms: keys.length ? percentile(keys, 50) : null,
    keyP95Ms: keys.length ? percentile(keys, 95) : null,
    keyMaxMs: keys.length ? Math.max(...keys) : null,
    keyP95MedianMs: median(runs.map((t) => percentile(t.keys, 95))),
    ...extra(runs),
  };
}
