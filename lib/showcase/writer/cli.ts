/**
 * The seed command's options (`scripts/seed-showcase.ts`), parsed and
 * checked without touching the network, so the rules are unit-tested.
 */
import { parseArgs } from "node:util";

import { buildShowcase } from "@/lib/showcase/content";
import {
  DEFAULT_NAMESPACE,
  isShowcaseNamespace,
  showcaseDocId,
} from "@/lib/showcase/writer/ids";
import { siteOrigin } from "@/lib/showcase/writer/plan";
import { DEFAULT_INTERVAL_MS } from "@/lib/showcase/writer/seed";

export const USAGE = `Usage: bun run seed:showcase --target <ws-url> --http <url> [options]
       bun run seed:showcase --print-ids [--namespace <name>]

  --target <url>      Hocus WebSocket URL (ws://127.0.0.1:1234). Required.
  --http <url>        The sandbox's Next.js origin (restore API). Required.
  --site <url>        Origin written into document links (default: --http).
  --origin <origin>   Origin header to send (default: the --http origin).
  --namespace <name>  Document id namespace (default: ${DEFAULT_NAMESPACE}).
  --interval-ms <n>   Pause between connections (default: ${DEFAULT_INTERVAL_MS}).
  --dry-run           Build and check everything, print the plan, write nothing.
                      Connects to nothing, so a remote target needs no --yes-remote.
  --reset             Also move the showcase tabs back after Playground, in order.
  --yes-remote        Required to write to any target that isn't localhost.
  --print-ids         Print the PURGE_KEEP_DOCUMENTS line for --namespace and exit.
  --help              This text.`;

export class UsageError extends Error {}

export interface SeedCliOptions {
  target: string;
  http: string;
  site: string;
  origin: string;
  namespace: string;
  intervalMs: number;
  dryRun: boolean;
  reset: boolean;
  /** A target or `--http` isn't localhost. */
  remote: boolean;
}

export type SeedCli =
  | { kind: "help" }
  | { kind: "print-ids"; namespace: string }
  | ({ kind: "seed" } & SeedCliOptions);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const isLocal = (url: URL) => LOCAL_HOSTS.has(url.hostname);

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

/**
 * The showcase's document ids under `namespace`, in story order: the value
 * of the retention purge's `PURGE_KEEP_DOCUMENTS` for that namespace.
 */
export function showcaseDocIds(namespace: string): string[] {
  return buildShowcase().docs.map((doc) => showcaseDocId(namespace, doc.slug));
}

/** `PURGE_KEEP_DOCUMENTS=<id>,<id>,…` for `namespace`. */
export const purgeKeepLine = (namespace: string): string =>
  `PURGE_KEEP_DOCUMENTS=${showcaseDocIds(namespace).join(",")}`;

/** Throws {@link UsageError} (or `TypeError` from `parseArgs`) on bad options. */
export function parseSeedCli(argv: string[]): SeedCli {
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
      "print-ids": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) return { kind: "help" };
  if (!isShowcaseNamespace(values.namespace))
    throw new UsageError(
      `--namespace: lower-case letters, digits and "-", at most 32 (got ${values.namespace})`,
    );
  if (values["print-ids"])
    return { kind: "print-ids", namespace: values.namespace };
  const target = parseUrl(values.target, "--target", ["ws:", "wss:"]);
  const http = parseUrl(values.http, "--http", ["http:", "https:"]);
  const site = values.site ? siteOrigin(values.site) : http.origin;
  if (!site)
    throw new UsageError(`--site: not an http(s) origin: ${values.site}`);
  const origin = values.origin ?? http.origin;
  const remote = [target, http].filter((url) => !isLocal(url));
  const dryRun = values["dry-run"];
  // A dry run connects to nothing, so only a write needs the confirmation.
  if (remote.length && !dryRun && !values["yes-remote"])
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
    kind: "seed",
    target: target.toString(),
    http: http.origin,
    site,
    origin,
    namespace: values.namespace,
    intervalMs,
    dryRun,
    reset: values.reset,
    remote: remote.length > 0,
  };
}
