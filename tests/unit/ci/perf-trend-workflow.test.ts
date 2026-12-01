/**
 * Q15: the perf trend is non-blocking and keeps tokens narrow. CI uploads
 * the perf reports from green pushes to main only (90 days); the weekly
 * workflow reads them with a read-only token and installs nothing; only
 * the drift-issue job writes, issues only, and it runs no repository code.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

type Step = {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  with?: Record<string, unknown>;
};
type Job = {
  name?: string;
  if?: string;
  needs?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};

const read = (file: string) =>
  parse(
    readFileSync(
      path.resolve(process.cwd(), ".github/workflows", file),
      "utf8",
    ),
  ) as Workflow;

const ci = read("ci.yml");
const trend = read("perf-trend.yml");

describe("perf reports in CI", () => {
  it("uploads them from green pushes to main only, for 90 days", () => {
    const step = ci.jobs.perf.steps?.find(
      (s) => s.name === "Upload perf reports",
    );
    expect(step?.if).toBe(
      "success() && github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    expect(String(step?.with?.name)).toStartWith("perf-reports-");
    expect(String(step?.with?.name)).toContain("matrix.key");
    expect(step?.with?.["retention-days"]).toBe(90);
  });

  it("never makes the trend a required check or a dependency", () => {
    for (const job of Object.values(ci.jobs))
      expect(String(job.needs ?? "")).not.toContain("trend");
  });
});

describe("perf-trend workflow", () => {
  it("runs weekly or by hand, never on pull requests or pushes", () => {
    expect(Object.keys(trend.on).sort()).toEqual([
      "schedule",
      "workflow_dispatch",
    ]);
  });

  it("reads with a read-only token and installs nothing", () => {
    expect(trend.permissions).toEqual({ contents: "read" });
    expect(trend.jobs.report.permissions).toEqual({
      contents: "read",
      actions: "read",
    });
    for (const step of trend.jobs.report.steps ?? [])
      expect(step.run ?? "").not.toMatch(/\bbun (install|add|update)\b/);
  });

  it("writes only issues, only on drift on main, without running repository code", () => {
    const job = trend.jobs["drift-issue"];
    expect(job.permissions).toEqual({ issues: "write" });
    expect(job.needs).toBe("report");
    expect(job.if).toBe(
      "needs.report.outputs.drift == 'true' && github.ref == 'refs/heads/main'",
    );
    for (const step of job.steps ?? []) {
      expect(step.uses ?? "").not.toContain("actions/checkout");
      expect(step.run ?? "").not.toMatch(/\bbun\b|\bgit\b/);
    }
  });
});
