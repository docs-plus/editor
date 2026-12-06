#!/usr/bin/env bun
import { parseArgs } from "node:util";

/**
 * Seeds a sandbox with the showcase (spec:
 * docs/superpowers/specs/2026-12-06-showcase-seed.md, runbook:
 * docs/operations/showcase-seed.md). An operator command only: nothing in
 * the app runs it.
 *
 *   bun run seed:showcase --target ws://127.0.0.1:1234 --http http://127.0.0.1:3000 --dry-run
 */
import { HocuspocusProvider } from "@hocuspocus/provider";

// Integration: import from "@/lib/showcase/content" and delete the stub.
import { buildShowcase } from "@/lib/showcase/writer/content-stub";
import { DEFAULT_NAMESPACE } from "@/lib/showcase/writer/ids";
import {
  planShowcase,
  type ShowcasePlan,
  ShowcasePlanError,
  siteOrigin,
} from "@/lib/showcase/writer/plan";
import { SeedRefusal } from "@/lib/showcase/writer/remote";
import {
  DEFAULT_INTERVAL_MS,
  type SeedReport,
  seedShowcase,
} from "@/lib/showcase/writer/seed";

const USAGE = `Usage: bun run seed:showcase --target <ws-url> --http <url> [options]

  --target <url>      Hocus WebSocket URL (ws://127.0.0.1:1234). Required.
  --http <url>        The sandbox's Next.js origin (restore API). Required.
  --site <url>        Origin written into document links (default: --http).
  --origin <origin>   Origin header to send (default: the --http origin).
  --namespace <name>  Document id namespace (default: ${DEFAULT_NAMESPACE}).
  --interval-ms <n>   Pause between connections (default: ${DEFAULT_INTERVAL_MS}).
  --dry-run           Build and check everything, print the plan, write nothing.
  --reset             Also move the showcase tabs back after Playground, in order.
  --yes-remote        Required for any target that isn't localhost.
  --help              This text.`;

class UsageError extends Error {}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isLocal(url: URL): boolean {
  return LOCAL_HOSTS.has(url.hostname);
}

function parseUrl(
  value: string | undefined,
  flag: string,
  schemes: string[],
): URL {
  if (!value) throw new UsageError(`${flag} is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError(`${flag}: not a URL: ${value}`);
  }
  if (!schemes.includes(url.protocol))
    throw new UsageError(
      `${flag}: use ${schemes.join(" or ")} (got ${url.protocol})`,
    );
  return url;
}

function parseCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      target: { type: "string" },
      http: { type: "string" },
      site: { type: "string" },
      origin: { type: "string" },
      namespace: { type: "string", default: DEFAULT_NAMESPACE },
      "interval-ms": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      reset: { type: "boolean", default: false },
      "yes-remote": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) return null;
  const target = parseUrl(values.target, "--target", ["ws:", "wss:"]);
  const http = parseUrl(values.http, "--http", ["http:", "https:"]);
  const site = values.site ? siteOrigin(values.site) : http.origin;
  if (!site)
    throw new UsageError(`--site: not an http(s) origin: ${values.site}`);
  const origin = values.origin ?? http.origin;
  const remote = [target, http].filter((url) => !isLocal(url));
  if (remote.length && !values["yes-remote"])
    throw new UsageError(
      `${remote.map((url) => url.host).join(", ")} is not localhost: check the plan with --dry-run, then pass --yes-remote`,
    );
  for (const url of remote)
    if (url.protocol === "ws:" || url.protocol === "http:")
      throw new UsageError(
        `${url.host}: a remote server needs wss:// and https://`,
      );
  const interval = values["interval-ms"] ?? String(DEFAULT_INTERVAL_MS);
  const intervalMs = Number.parseInt(interval, 10);
  if (!/^\d+$/.test(interval) || intervalMs > 600_000)
    throw new UsageError("--interval-ms: a whole number of milliseconds");
  return {
    target: target.toString(),
    http: http.origin,
    site,
    origin,
    namespace: values.namespace,
    intervalMs,
    dryRun: values["dry-run"],
    reset: values.reset,
    remote: remote.length > 0,
  };
}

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
  let options: ReturnType<typeof parseCli>;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError || error instanceof TypeError))
      throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (!options) {
    console.log(USAGE);
    return 0;
  }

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
