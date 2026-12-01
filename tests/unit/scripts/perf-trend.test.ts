/**
 * Q15: performance trend reports. The perf specs' JSON reports become one
 * series per metric; the recent median is compared with the baseline and
 * a rise over 15% is flagged as drift; nothing here can fail a build.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  extractMetrics,
  MIN_POINTS,
  readSeries,
  report,
  sparkline,
  trendOf,
} from "@/scripts/perf-trend";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A collected folder: one run per value, each with a typing report. */
function collected(
  values: number[],
  extra: (run: number) => [string, unknown][] = () => [],
) {
  const dir = mkdtempSync(join(tmpdir(), "perf-trend-"));
  dirs.push(dir);
  values.forEach((on, i) => {
    const run = join(dir, String(1000 + i), "perf-reports-perf-typing");
    mkdirSync(run, { recursive: true });
    writeFileSync(
      join(dir, String(1000 + i), "run.json"),
      JSON.stringify({
        id: 1000 + i,
        createdAt: `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
        headSha: `sha${i}`,
      }),
    );
    writeFileSync(
      join(run, `perf-report-${i}.json`),
      JSON.stringify({
        results: [
          { label: "500 headings (mixed)", on, off: 10, ratio: on / 10 },
        ],
      }),
    );
    for (const [name, data] of extra(i))
      writeFileSync(join(run, name), JSON.stringify(data));
  });
  return dir;
}

describe("extractMetrics", () => {
  it("reads every report the perf specs write, and ignores others", () => {
    expect(
      extractMetrics("perf-report-1.json", {
        results: [{ label: "500 headings", on: 12, off: 10, ratio: 1.2 }],
      }),
    ).toEqual([
      {
        metric: "typing 500 headings: toolbar on p95",
        value: 12,
        unit: "ms",
        retry: 0,
      },
      {
        metric: "typing 500 headings: toolbar off p95",
        value: 10,
        unit: "ms",
        retry: 0,
      },
      {
        metric: "typing 500 headings: on/off ratio",
        value: 1.2,
        unit: "ratio",
        retry: 0,
      },
    ]);
    expect(
      extractMetrics("toolbar-catch-up-1.json", { maxMs: 8, sumMs: 40 }),
    ).toHaveLength(2);
    expect(
      extractMetrics("toolbar-arrow-p95-1.json", {
        withToolbar: { arrow: 5, shift: 9 },
      }),
    ).toHaveLength(2);
    expect(
      extractMetrics("find-perf-1.json", {
        case: "1,000 hits",
        stats: { open: { median: 3, p95: 7 } },
      }).map((m) => m.metric),
    ).toEqual([
      "find 1,000 hits: key to paint median",
      "find 1,000 hits: key to paint p95",
    ]);
    expect(
      extractMetrics("page-engine-perf-1.json", {
        classicMedianMs: 9,
        defaultMedianMs: 9.5,
      }),
    ).toHaveLength(2);
    expect(
      extractMetrics("image-encoder-perf-1.json", { workerLongestGapMs: 20 }),
    ).toHaveLength(1);
    expect(extractMetrics("soak-report-1.json", { anything: 1 })).toEqual([]);
    expect(extractMetrics("perf-report-1.json", null)).toEqual([]);
    // A missing or non-numeric value is skipped, not NaN.
    expect(
      extractMetrics("toolbar-catch-up-1.json", { maxMs: "fast" }),
    ).toEqual([]);
  });
});

describe("trends", () => {
  it("flags a rise of more than 15% in the recent median as drift", () => {
    const steady = [10, 10, 11, 10, 10];
    const dir = collected([...steady, 10, 13, 13, 13, 13, 13]);
    const [on] = readSeries(dir).filter((s) =>
      s.metric.endsWith("toolbar on p95"),
    );
    const trend = trendOf(on);
    expect(trend.runs).toBe(11);
    expect(trend.baseline).toBe(10);
    expect(trend.recent).toBe(13);
    expect(trend.change).toBeCloseTo(0.3);
    expect(trend.drift).toBe(true);
    // The off arm stayed flat.
    const off = readSeries(dir).find((s) =>
      s.metric.endsWith("toolbar off p95"),
    );
    expect(off && trendOf(off).drift).toBe(false);
  });

  it("does not judge a metric with too few runs", () => {
    const dir = collected(Array.from({ length: MIN_POINTS - 1 }, () => 50));
    const [series] = readSeries(dir);
    expect(trendOf(series)).toMatchObject({ change: null, drift: false });
  });

  it("orders points by run date and takes the median of a retried test's reports", () => {
    const dir = collected([10, 10, 10, 10, 10, 10, 10, 10], (run) =>
      run === 7
        ? [
            [
              "perf-report-retry.json",
              {
                results: [
                  { label: "500 headings (mixed)", on: 30, off: 10, ratio: 3 },
                ],
              },
            ],
          ]
        : [],
    );
    const series = readSeries(dir).find((s) =>
      s.metric.endsWith("toolbar on p95"),
    );
    expect(series?.points.map((p) => p.runId)).toEqual(
      Array.from({ length: 8 }, (_, i) => 1000 + i),
    );
    expect(series?.points.at(-1)?.value).toBe(20);
  });

  it("keeps only a retried test's last attempt (the failed first one is dropped)", () => {
    const dir = collected([10, 10, 10, 10, 10, 10, 10, 10], (run) =>
      run === 7
        ? [
            ["toolbar-catch-up-a.json", { retry: 0, maxMs: 90, sumMs: 900 }],
            ["toolbar-catch-up-b.json", { retry: 1, maxMs: 8, sumMs: 80 }],
            [
              "perf-report-retried.json",
              {
                results: [
                  {
                    retry: 1,
                    label: "500 headings (mixed)",
                    on: 11,
                    off: 10,
                    ratio: 1.1,
                  },
                ],
              },
            ],
          ]
        : [],
    );
    const series = readSeries(dir);
    const longest = series.find(
      (s) => s.metric === "toolbar catch-up: longest commit",
    );
    expect(longest?.points.map((p) => p.value)).toEqual([8]);
    // The typing result: run 7's first-attempt report (retry 0, on 10) is
    // outranked by the retried one (on 11).
    const on = series.find((s) => s.metric.endsWith("toolbar on p95"));
    expect(on?.points.at(-1)?.value).toBe(11);
    expect(
      extractMetrics("toolbar-catch-up-x.json", { maxMs: 5 })[0]?.retry,
    ).toBe(0);
  });

  it("an empty or missing folder reports nothing, without failing", () => {
    expect(readSeries(join(tmpdir(), "no-such-perf-dir"))).toEqual([]);
    expect(report([])).toContain("(no perf reports yet)");
  });
});

describe("report", () => {
  it("lists each metric with its baseline, recent median, change and a sparkline", () => {
    const dir = collected([10, 10, 10, 10, 10, 13, 13, 13, 13, 13]);
    const text = report(readSeries(dir).map((s) => trendOf(s)));
    expect(text).toContain("**2 metrics drifted:**");
    expect(text).toContain(
      "| typing 500 headings (mixed): toolbar on p95 | 10 | 10.0 ms | 13.0 ms | +30.0% ⚠️ |",
    );
    expect(sparkline([1, 2, 3])).toBe("▁▅█");
    expect(sparkline([4, 4])).toBe("▄▄");
  });
});
