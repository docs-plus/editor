/**
 * Writes a planned showcase to a Hocus server: each document's content in
 * place, then the showcase tabs in `global-tabs`. One connection at a
 * time, paced under the server's Throttle, each write confirmed by a sync
 * check and verified by reading it back on a fresh connection. The first
 * refusal stops the run with the server's reason.
 */
import { isDeepStrictEqual } from "node:util";

import { yDocToJSON } from "@/lib/headless/headless-schema";
import type { RestoreResult } from "@/lib/platform/document-index";
import { TABS_DOC } from "@/lib/security/doc-id-validator";
import { replaceDocumentContent } from "@/lib/showcase/writer/document";
import type { ShowcasePlan } from "@/lib/showcase/writer/plan";
import {
  openRemoteDoc,
  type ProviderClass,
  type RemoteDoc,
  SeedRefusal,
} from "@/lib/showcase/writer/remote";
import {
  inStoryOrder,
  syncShowcaseTabs,
  type TabsChange,
} from "@/lib/showcase/writer/tabs";
import { sanitizeTabs } from "@/lib/tab-api";

/**
 * Between two connections. Hocus's Throttle (on by default) bans an
 * address after 15 connection attempts in 60 s; one every 5 s stays at 12.
 */
export const DEFAULT_INTERVAL_MS = 5_000;

export interface SeedOptions {
  /** The Hocus WebSocket URL. */
  target: string;
  /** The Next.js origin, for the restore API. */
  http: string;
  /** The Origin header to send (a browser on the site sends the site's). */
  origin?: string;
  reset?: boolean;
  intervalMs?: number;
  timeoutMs?: number;
  Provider: ProviderClass;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
}

export type DocOutcome = "created" | "updated" | "unchanged";

export interface SeedReport {
  docs: { slug: string; id: string; outcome: DocOutcome; bytes: number }[];
  tabs: TabsChange;
  restored: Record<string, RestoreResult>;
}

export async function seedShowcase(
  plan: ShowcasePlan,
  options: SeedOptions,
): Promise<SeedReport> {
  const {
    target,
    http,
    origin,
    reset = false,
    intervalMs = DEFAULT_INTERVAL_MS,
    timeoutMs,
    Provider,
    fetch: fetchImpl = fetch,
    log = () => {},
    now = Date.now,
  } = options;

  let last = Number.NEGATIVE_INFINITY;
  const open = async (name: string) => {
    const wait = last + intervalMs - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    last = Date.now();
    return openRemoteDoc({ url: target, name, origin, Provider, timeoutMs });
  };
  const using = async <T>(
    name: string,
    run: (remote: RemoteDoc) => Promise<T>,
  ) => {
    const remote = await open(name);
    try {
      return await run(remote);
    } finally {
      remote.close();
    }
  };

  const docs: SeedReport["docs"] = [];
  for (const planned of plan.docs) {
    const result = await using(planned.id, async (remote) => {
      const fresh = remote.doc.getXmlFragment("default").length === 0;
      const bytes = replaceDocumentContent(remote.doc, planned.node);
      if (bytes > 0) await remote.confirm();
      const outcome: DocOutcome = fresh
        ? "created"
        : bytes
          ? "updated"
          : "unchanged";
      return { outcome, bytes };
    });
    await using(planned.id, async (remote) => {
      if (!isDeepStrictEqual(yDocToJSON(remote.doc), planned.canonical))
        throw new SeedRefusal(
          "mismatch",
          `${planned.slug}: the server's copy doesn't match what was written (someone edited it meanwhile?); re-run`,
        );
    });
    log(`  ${result.outcome.padEnd(9)} ${planned.title} (${planned.id})`);
    docs.push({ slug: planned.slug, id: planned.id, ...result });
  }

  const showcaseTabs = plan.docs.map(({ id, title }) => ({ id, title }));
  const { tabs, restored } = await using(TABS_DOC, async (remote) => {
    const listed = new Set(
      sanitizeTabs(remote.doc.getArray<unknown>("tabs").toArray()).map(
        (t) => t.id,
      ),
    );
    const missing = showcaseTabs
      .filter((t) => !listed.has(t.id))
      .map((t) => t.id);
    // A closed tab is restored through the server first, as Undo and
    // Recently closed do, so its closure doesn't outlive the listing.
    const restored = missing.length
      ? await restoreDocuments(fetchImpl, http, origin, missing)
      : {};
    const tabs = syncShowcaseTabs(remote.doc, showcaseTabs, {
      reset,
      now: now(),
    });
    await remote.confirm();
    return { tabs, restored };
  });
  await using(TABS_DOC, async (remote) => {
    const raw = remote.doc.getArray<unknown>("tabs").toArray();
    const ids = new Set(sanitizeTabs(raw).map((t) => t.id));
    const unlisted = showcaseTabs.filter((t) => !ids.has(t.id));
    if (unlisted.length)
      throw new SeedRefusal(
        "mismatch",
        `the tab list is missing ${unlisted.map((t) => t.title).join(", ")} after the write; re-run`,
      );
    if (reset && !inStoryOrder(raw, showcaseTabs))
      throw new SeedRefusal(
        "mismatch",
        "the showcase tabs aren't in story order after --reset (someone moved one meanwhile?); re-run",
      );
  });
  return { docs, tabs, restored };
}

/** `POST /api/documents/restore`: one request for every id. */
async function restoreDocuments(
  fetchImpl: typeof fetch,
  http: string,
  origin: string | undefined,
  ids: string[],
): Promise<Record<string, RestoreResult>> {
  let response: Response;
  try {
    response = await fetchImpl(new URL("/api/documents/restore", http), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ ids }),
    });
  } catch (error) {
    throw new SeedRefusal(
      "unreachable",
      `restore: couldn't reach ${http} (${(error as Error).message}); check --http`,
    );
  }
  if (response.status === 429)
    throw new SeedRefusal(
      "throttled",
      "restore: the server's HTTP_MUTATION_RATE_LIMIT is used up; wait a minute and re-run",
    );
  if (response.status !== 200)
    throw new SeedRefusal(
      `http_${response.status}`,
      `restore: ${http} answered ${response.status}; check --http points at the sandbox's Next.js server`,
    );
  const body = (await response.json()) as {
    results?: Record<string, RestoreResult>;
  };
  return body.results ?? {};
}
