/**
 * Performance trends (test strategy Q15): the perf budgets pass or fail
 * on one run, but a slow creep passes every time. This reads the JSON
 * reports the perf specs write (`test-reports/`, uploaded by green pushes
 * to `main` as `perf-reports-<suite>`, kept 90 days) and shows each metric
 * over time. Non-blocking: it never fails a build.
 *
 *   bun scripts/perf-trend.ts collect --out <dir> [--days 90] [--limit 2000]
 *     downloads the reports of green pushes to main with `gh` (read-only),
 *     one folder per run with its `run.json`.
 *   bun scripts/perf-trend.ts report <dir> [--json <file>] [--threshold 0.15]
 *     prints the Markdown report; `--json` also writes the series. A metric
 *     whose recent median is over the threshold above its baseline is
 *     flagged as drift, and `drift=true|false` is printed to
 *     $GITHUB_OUTPUT when set.
 *
 * Every metric is a time (or a ratio of times): lower is better.
 * Dependency-free (runs without `bun install`).
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const PERF_ARTIFACTS = [
  "perf-reports-perf-typing",
  "perf-reports-perf-features",
];
export const DRIFT_THRESHOLD = 0.15;
/** Runs in the recent window, and the fewest points a metric needs. */
export const RECENT_RUNS = 5;
export const MIN_POINTS = RECENT_RUNS + 3;

export type Metric = {
  metric: string;
  value: number;
  unit: "ms" | "ratio";
  /** The test attempt that measured it (`testInfo.retry`; 0 when absent). */
  retry?: number;
};
export type RunInfo = { id: number; createdAt: string; headSha: string };
export type Point = { runId: number; date: string; sha: string; value: number };
export type Series = { metric: string; unit: Metric["unit"]; points: Point[] };

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

type Extractor = (data: Record<string, unknown>) => Metric[];

/** One extractor per report the perf specs write, by file name prefix. */
const EXTRACTORS: [prefix: string, extract: Extractor][] = [
  [
    "perf-report-",
    (data) =>
      ((data.results as Record<string, unknown>[] | undefined) ?? []).flatMap(
        (result) => {
          const label = String(result.label ?? "?");
          const metrics: Metric[] = [];
          for (const [key, name, unit] of [
            ["on", "toolbar on p95", "ms"],
            ["off", "toolbar off p95", "ms"],
            ["ratio", "on/off ratio", "ratio"],
          ] as const) {
            const value = num(result[key]);
            if (value !== null)
              metrics.push({ metric: `typing ${label}: ${name}`, value, unit });
          }
          return metrics;
        },
      ),
  ],
  [
    "toolbar-catch-up-",
    (data) =>
      (
        [
          ["maxMs", "toolbar catch-up: longest commit"],
          ["sumMs", "toolbar catch-up: total"],
        ] as const
      ).flatMap(([key, metric]) => {
        const value = num(data[key]);
        return value === null ? [] : [{ metric, value, unit: "ms" as const }];
      }),
  ],
  [
    "toolbar-arrow-p95-",
    (data) => {
      const withToolbar = (data.withToolbar ?? {}) as Record<string, unknown>;
      return (
        [
          ["arrow", "toolbar: arrow p95"],
          ["shift", "toolbar: shift+arrow p95"],
        ] as const
      ).flatMap(([key, metric]) => {
        const value = num(withToolbar[key]);
        return value === null ? [] : [{ metric, value, unit: "ms" as const }];
      });
    },
  ],
  [
    "find-perf-",
    (data) => {
      const open = ((data.stats as Record<string, unknown> | undefined)?.open ??
        {}) as Record<string, unknown>;
      const name = String(data.case ?? "?");
      return (
        [
          ["median", "key to paint median"],
          ["p95", "key to paint p95"],
        ] as const
      ).flatMap(([key, label]) => {
        const value = num(open[key]);
        return value === null
          ? []
          : [{ metric: `find ${name}: ${label}`, value, unit: "ms" as const }];
      });
    },
  ],
  [
    "page-engine-perf-",
    (data) =>
      (
        [
          ["classicMedianMs", "page engine: classic typing p95"],
          ["defaultMedianMs", "page engine: default typing p95"],
        ] as const
      ).flatMap(([key, metric]) => {
        const value = num(data[key]);
        return value === null ? [] : [{ metric, value, unit: "ms" as const }];
      }),
  ],
  [
    "image-encoder-perf-",
    (data) => {
      const value = num(data.workerLongestGapMs);
      return value === null
        ? []
        : [
            {
              metric: "image encoder: longest main-thread gap",
              value,
              unit: "ms" as const,
            },
          ];
    },
  ],
];

/**
 * The metrics in one report file (by its name), or none for others, each
 * with the attempt that measured it: the report's `retry`, or (in the
 * typing report) each result's own.
 */
export function extractMetrics(fileName: string, data: unknown): Metric[] {
  if (typeof data !== "object" || data === null) return [];
  const found = EXTRACTORS.find(([prefix]) => fileName.startsWith(prefix));
  if (!found) return [];
  const record = data as Record<string, unknown>;
  const fileRetry = num(record.retry) ?? 0;
  if (fileName.startsWith("perf-report-")) {
    // One result per test, each with its own attempt.
    const results =
      (record.results as Record<string, unknown>[] | undefined) ?? [];
    return results.flatMap((result) =>
      found[1]({ results: [result] }).map((metric) => ({
        ...metric,
        retry: num(result.retry) ?? fileRetry,
      })),
    );
  }
  return found[1](record).map((metric) => ({ ...metric, retry: fileRetry }));
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Reads `<dir>/<run>/run.json` and every report under it into series. */
export function readSeries(dir: string): Series[] {
  const series = new Map<string, Series>();
  if (!existsSync(dir)) return [];
  for (const runDir of readdirSync(dir)) {
    const path = join(dir, runDir);
    if (!statSync(path).isDirectory() || !existsSync(join(path, "run.json")))
      continue;
    const run = JSON.parse(
      readFileSync(join(path, "run.json"), "utf8"),
    ) as RunInfo;
    const files = readdirSync(path, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".json") && !file.endsWith("run.json"));
    // A retried test measured again: only its last attempt counts (the
    // failed first attempt is not this commit's speed). Several values
    // from that attempt: their median.
    const perRun = new Map<
      string,
      { unit: Metric["unit"]; retry: number; values: number[] }
    >();
    for (const file of files) {
      let data: unknown;
      try {
        data = JSON.parse(readFileSync(join(path, file), "utf8"));
      } catch {
        continue;
      }
      const name = file.split(/[\\/]/).at(-1) ?? file;
      for (const metric of extractMetrics(name, data)) {
        const retry = metric.retry ?? 0;
        const entry = perRun.get(metric.metric);
        if (!entry || retry > entry.retry)
          perRun.set(metric.metric, {
            unit: metric.unit,
            retry,
            values: [metric.value],
          });
        else if (retry === entry.retry) entry.values.push(metric.value);
      }
    }
    for (const [metric, { unit, values }] of perRun) {
      const entry = series.get(metric) ?? { metric, unit, points: [] };
      entry.points.push({
        runId: run.id,
        date: run.createdAt,
        sha: run.headSha,
        value: median(values),
      });
      series.set(metric, entry);
    }
  }
  for (const entry of series.values())
    entry.points.sort((a, b) => a.date.localeCompare(b.date));
  return [...series.values()].sort((a, b) => a.metric.localeCompare(b.metric));
}

export type Trend = {
  metric: string;
  unit: Metric["unit"];
  runs: number;
  baseline: number | null;
  recent: number | null;
  /** (recent − baseline) / baseline, or null with too few runs. */
  change: number | null;
  drift: boolean;
  last: number[];
};

/** Recent median (last RECENT_RUNS) against everything before it. */
export function trendOf(series: Series, threshold = DRIFT_THRESHOLD): Trend {
  const values = series.points.map((point) => point.value);
  const enough = values.length >= MIN_POINTS;
  const baseline = enough ? median(values.slice(0, -RECENT_RUNS)) : null;
  const recent = enough ? median(values.slice(-RECENT_RUNS)) : null;
  const change =
    baseline !== null && recent !== null && baseline > 0
      ? (recent - baseline) / baseline
      : null;
  return {
    metric: series.metric,
    unit: series.unit,
    runs: values.length,
    baseline,
    recent,
    change,
    drift: change !== null && change > threshold,
    last: values.slice(-20),
  };
}

const BARS = "▁▂▃▄▅▆▇█";
export function sparkline(values: number[]): string {
  if (values.length === 0) return "";
  const low = Math.min(...values);
  const high = Math.max(...values);
  return values
    .map((value) =>
      high === low
        ? BARS[3]
        : BARS[Math.round(((value - low) / (high - low)) * (BARS.length - 1))],
    )
    .join("");
}

const show = (value: number | null, unit: Metric["unit"]) =>
  value === null
    ? "–"
    : unit === "ms"
      ? `${value.toFixed(1)} ms`
      : value.toFixed(3);

export function report(trends: Trend[], threshold = DRIFT_THRESHOLD): string {
  const drifted = trends.filter((trend) => trend.drift);
  const lines = [
    "## Performance trends",
    "",
    `Green pushes to main, last 90 days. Drift: the median of the last ${RECENT_RUNS} runs is more than ${Math.round(threshold * 100)}% above the median before them (lower is better; at least ${MIN_POINTS} runs).`,
    "",
    drifted.length > 0
      ? `**${drifted.length} metric${drifted.length === 1 ? "" : "s"} drifted:** ${drifted.map((trend) => trend.metric).join("; ")}`
      : "No metric drifted.",
    "",
    "| Metric | Runs | Baseline | Recent | Change | Last 20 |",
    "|---|---|---|---|---|---|",
  ];
  for (const trend of trends) {
    const change =
      trend.change === null
        ? "–"
        : `${trend.change >= 0 ? "+" : ""}${(trend.change * 100).toFixed(1)}%${trend.drift ? " ⚠️" : ""}`;
    lines.push(
      `| ${trend.metric} | ${trend.runs} | ${show(trend.baseline, trend.unit)} | ${show(trend.recent, trend.unit)} | ${change} | ${sparkline(trend.last)} |`,
    );
  }
  if (trends.length === 0) lines.push("| (no perf reports yet) | | | | | |");
  return `${lines.join("\n")}\n`;
}

/** Downloads the perf reports of green pushes to main (read-only `gh`). */
function collect(out: string, days: number, limit: number): void {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const listed = spawnSync(
    "gh",
    [
      "run",
      "list",
      "--workflow",
      "ci.yml",
      "--branch",
      "main",
      "--event",
      "push",
      "--status",
      "success",
      "--limit",
      String(limit),
      "--json",
      "databaseId,createdAt,headSha",
    ],
    { encoding: "utf8" },
  );
  if (listed.status !== 0) throw new Error(`gh run list: ${listed.stderr}`);
  const runs = (
    JSON.parse(listed.stdout) as {
      databaseId: number;
      createdAt: string;
      headSha: string;
    }[]
  ).filter((run) => run.createdAt >= since);
  mkdirSync(out, { recursive: true });
  let kept = 0;
  for (const run of runs) {
    const dir = join(out, String(run.databaseId));
    mkdirSync(dir, { recursive: true });
    // A run before the upload existed, or with expired artifacts: skipped.
    const got = PERF_ARTIFACTS.filter(
      (name) =>
        spawnSync(
          "gh",
          [
            "run",
            "download",
            String(run.databaseId),
            "-n",
            name,
            "-D",
            join(dir, name),
          ],
          { encoding: "utf8" },
        ).status === 0,
    );
    if (got.length === 0) continue;
    writeFileSync(
      join(dir, "run.json"),
      JSON.stringify({
        id: run.databaseId,
        createdAt: run.createdAt,
        headSha: run.headSha,
      }),
    );
    kept += 1;
  }
  console.log(`perf trend: ${kept} of ${runs.length} runs had perf reports`);
}

function main(argv: string[]): void {
  const [command, ...rest] = argv;
  const flag = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (command === "collect") {
    const out = flag("--out");
    if (!out) throw new Error("collect needs --out <dir>");
    // Enough runs for 90 days of pushes to main; gh pages through them.
    collect(out, Number(flag("--days") ?? 90), Number(flag("--limit") ?? 2000));
    return;
  }
  if (command === "report") {
    const dir = rest[0];
    if (!dir) throw new Error("report needs <dir>");
    const threshold = Number(flag("--threshold") ?? DRIFT_THRESHOLD);
    const trends = readSeries(dir).map((series) => trendOf(series, threshold));
    process.stdout.write(report(trends, threshold));
    const json = flag("--json");
    if (json) writeFileSync(json, `${JSON.stringify(trends, null, 2)}\n`);
    const drift = trends.some((trend) => trend.drift);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `drift=${drift}\n`);
    return;
  }
  console.error(
    "usage: bun scripts/perf-trend.ts collect --out <dir> | report <dir> [--json <file>]",
  );
  process.exitCode = 2;
}

if (import.meta.main) main(process.argv.slice(2));
