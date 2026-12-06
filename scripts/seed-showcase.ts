#!/usr/bin/env bun
/**
 * Seeds a sandbox with the showcase (spec:
 * docs/superpowers/specs/2026-12-06-showcase-seed.md, runbook:
 * docs/operations/showcase-seed.md). An operator command only: nothing in
 * the app runs it.
 *
 *   bun run seed:showcase --target ws://127.0.0.1:1234 --http http://127.0.0.1:3000 --dry-run
 */
import { HocuspocusProvider } from "@hocuspocus/provider";

import { buildShowcase } from "@/lib/showcase/content";
import {
  parseSeedCli,
  purgeKeepLine,
  type SeedCli,
  USAGE,
  UsageError,
} from "@/lib/showcase/writer/cli";
import {
  planShowcase,
  type ShowcasePlan,
  ShowcasePlanError,
} from "@/lib/showcase/writer/plan";
import { SeedRefusal } from "@/lib/showcase/writer/remote";
import { type SeedReport, seedShowcase } from "@/lib/showcase/writer/seed";

/** `1 link`, `2 links`. */
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function printPlan(plan: ShowcasePlan, target: string, mode: string): void {
  const sum = (pick: (doc: ShowcasePlan["docs"][number]) => number) =>
    plan.docs.reduce((n, doc) => n + pick(doc), 0);
  console.log(`Showcase: ${plan.premise}`);
  console.log(
    `Plan (${mode}): ${plan.docs.length} documents to ${target}, namespace "${plan.namespace}"`,
  );
  for (const [i, doc] of plan.docs.entries())
    console.log(
      `  ${i + 1}. ${doc.title}  ${doc.id}  ${(doc.bytes / 1024).toFixed(1)} KiB, ${count(doc.links, "link")}, ${count(doc.chips, "chip")}, ${count(doc.threads, "thread")}`,
    );
  console.log(
    `  ${sum((d) => d.links)} showcase links resolved to ${plan.site}/?doc=…; ${sum((d) => d.chips)} smart chips converted to links (the sandbox has no chips)`,
  );
  console.log(
    `  ${sum((d) => d.threads)} comment threads (${sum((d) => d.replies)} replies) built and anchored, not written: sandbox documents don't take comments`,
  );
}

function printReport(plan: ShowcasePlan, report: SeedReport): void {
  const { tabs, restored } = report;
  const gone = Object.entries(restored).filter(([, r]) => r === "gone");
  console.log(
    `Tabs: ${tabs.added.length} listed, ${tabs.renamed.length} renamed${tabs.reordered ? ", moved back into story order" : ""}${tabs.duplicates ? `, ${tabs.duplicates} duplicates removed` : ""}${tabs.bootstrapped ? " (new tab list: Playground first)" : ""}`,
  );
  const back = Object.values(restored).filter((r) => r === "restored").length;
  if (back)
    console.log(
      `Restored ${back} closed showcase tabs through the restore API.`,
    );
  for (const [id] of gone)
    console.log(
      `  warning: ${id} was closed past its restore window; listed again, so the purge keeps it`,
    );
  console.log("\nDone. The showcase:");
  for (const doc of plan.docs) console.log(`  ${doc.title}  ${doc.url}`);
}

async function main(): Promise<number> {
  let cli: SeedCli;
  try {
    cli = parseSeedCli(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError || error instanceof TypeError))
      throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (cli.kind === "help") {
    console.log(USAGE);
    return 0;
  }
  if (cli.kind === "print-ids") {
    console.log(purgeKeepLine(cli.namespace));
    return 0;
  }
  const options = cli;

  let plan: ShowcasePlan;
  try {
    plan = planShowcase(buildShowcase(), {
      namespace: options.namespace,
      site: options.site,
    });
  } catch (error) {
    if (!(error instanceof ShowcasePlanError)) throw error;
    console.error(error.message);
    return 1;
  }
  printPlan(
    plan,
    options.target,
    options.dryRun
      ? "dry run, nothing written"
      : options.reset
        ? "write, --reset"
        : "write",
  );
  // What the retention purge must keep (runbook: "Retention").
  console.log(`  Retention: ${purgeKeepLine(plan.namespace)}`);
  if (options.dryRun) return 0;
  if (options.remote)
    console.log(`Writing to a remote server (${options.target}).`);

  try {
    const report = await seedShowcase(plan, {
      target: options.target,
      http: options.http,
      origin: options.origin,
      reset: options.reset,
      intervalMs: options.intervalMs,
      Provider: HocuspocusProvider,
      log: (line) => console.log(line),
    });
    printReport(plan, report);
    return 0;
  } catch (error) {
    if (!(error instanceof SeedRefusal)) throw error;
    console.error(`\nStopped: ${error.message}`);
    console.error(
      "Nothing after this step was written. A re-run continues safely: it replaces content in place.",
    );
    return 1;
  }
}

process.exit(await main());
