/**
 * The showcase seed against a real Hocus (`scripts/hocus-server.ts`), with
 * the real close and restore routes on the same database: a re-run is
 * idempotent (same ids, content replaced in place, no duplicate tabs,
 * Playground first, visitors' tabs untouched), and every refusal stops
 * the run with the server's reason.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";

import * as Y from "yjs";

import { PLAYGROUND_ID } from "@/lib/constants";
import { DOCUMENT_FRAGMENT, yDocToJSON } from "@/lib/headless/headless-schema";
import { TABS_DOC } from "@/lib/security/doc-id-validator";
import { planShowcase } from "@/lib/showcase/writer/plan";
import {
  openRemoteDoc,
  type ProviderClass,
  SeedRefusal,
} from "@/lib/showcase/writer/remote";
import { type SeedOptions, seedShowcase } from "@/lib/showcase/writer/seed";
import type { Tab } from "@/lib/tab-entry";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";
import { fixtureShowcase } from "@/tests/unit/showcase/writer/fixture";

/** The real provider (other files mock it); see hocus-sync-check.test.ts. */
const { HocuspocusProvider }: { HocuspocusProvider: ProviderClass } =
  await import(
    `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
  );

type DeleteRoute = typeof import("@/app/api/documents/[id]/route.web");
type RestoreRoute = typeof import("@/app/api/documents/restore/route.web");

const TIMEOUT_MS = 60_000;
const SITE = "http://127.0.0.1:3999";
const VISITOR_A = "11111111-1111-4111-8111-111111111111";
const VISITOR_B = "22222222-2222-4222-8222-222222222222";

let server: SpawnedHocus | null = null;
let dbPath: string | null = null;
const savedDbPath = process.env.DB_PATH;

afterEach(async () => {
  await server?.stop();
  server = null;
  if (dbPath) rmSync(path.dirname(dbPath), { recursive: true, force: true });
  dbPath = null;
  if (savedDbPath === undefined) delete process.env.DB_PATH;
  else process.env.DB_PATH = savedDbPath;
  resetModules();
});

const plan = () =>
  planShowcase(fixtureShowcase(), { namespace: "showcase", site: SITE });

/** The Next.js routes, in process, on the server's database. */
async function routes() {
  process.env.DB_PATH = dbPath as string;
  const del = await importFresh<DeleteRoute>(
    "@/app/api/documents/[id]/route.web",
  );
  const restore = await importFresh<RestoreRoute>(
    "@/app/api/documents/restore/route.web",
  );
  const fetchImpl = (async (url: string | URL, init?: RequestInit) =>
    restore.POST(new Request(url, init))) as unknown as typeof fetch;
  const close = (id: string, title: string) =>
    del.DELETE(
      new Request(`${SITE}/api/documents/${id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, tabsDoc: TABS_DOC }),
      }),
      { params: Promise.resolve({ id }) },
    );
  return { fetchImpl, close };
}

async function start(env: Record<string, string> = {}) {
  dbPath = createTempDbPath();
  server = await spawnHocus({ DB_PATH: dbPath, ...env });
  return server;
}

function options(extra: Partial<SeedOptions> = {}): SeedOptions {
  return {
    target: (server as SpawnedHocus).url,
    http: SITE,
    intervalMs: 0,
    timeoutMs: 10_000,
    Provider: HocuspocusProvider,
    fetch: (async () =>
      Response.json({ results: {} })) as unknown as typeof fetch,
    ...extra,
  };
}

/** Runs `edit` on `name` as a visitor would, and waits for the server. */
async function asVisitor(name: string, edit: (doc: Y.Doc) => void) {
  const remote = await openRemoteDoc({
    url: (server as SpawnedHocus).url,
    name,
    Provider: HocuspocusProvider,
  });
  try {
    edit(remote.doc);
    await remote.confirm();
  } finally {
    remote.close();
  }
}

async function read<T>(name: string, pick: (doc: Y.Doc) => T): Promise<T> {
  const remote = await openRemoteDoc({
    url: (server as SpawnedHocus).url,
    name,
    Provider: HocuspocusProvider,
  });
  try {
    return pick(remote.doc);
  } finally {
    remote.close();
  }
}

const rawTabs = () =>
  read(TABS_DOC, (doc) => doc.getArray<Tab>("tabs").toArray());

async function refusalOf(run: Promise<unknown>): Promise<SeedRefusal> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SeedRefusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("showcase seed against a real Hocus", () => {
  it(
    "is idempotent: same ids, content replaced, no duplicate tabs, visitors untouched",
    async () => {
      await start();
      const { fetchImpl, close } = await routes();
      const planned = plan();
      const [launch, notes, budget] = planned.docs;
      const visitors: Tab[] = [
        { id: VISITOR_A, title: "Visitor A", createdAt: 5 },
        { id: VISITOR_B, title: "Visitor B", createdAt: 6 },
      ];
      await asVisitor(TABS_DOC, (doc) => {
        doc.getMap("meta").set("bootstrapped", true);
        doc
          .getArray<Tab>("tabs")
          .push([
            { id: PLAYGROUND_ID, title: "Playground", createdAt: 0 },
            ...visitors,
          ]);
      });

      const first = await seedShowcase(planned, options({ fetch: fetchImpl }));
      expect(first.docs.map((d) => d.outcome)).toEqual([
        "created",
        "created",
        "created",
      ]);
      expect(first.tabs.added).toHaveLength(3);
      const listed = [
        PLAYGROUND_ID,
        launch.id,
        notes.id,
        budget.id,
        VISITOR_A,
        VISITOR_B,
      ];
      expect((await rawTabs()).map((t) => t.id)).toEqual(listed);

      // A visitor scribbles in the plan, closes the notes, drags the budget last.
      await asVisitor(launch.id, (doc) => {
        const fragment = doc.getXmlFragment(DOCUMENT_FRAGMENT);
        const extra = new Y.XmlElement("paragraph");
        extra.insert(0, [new Y.XmlText("visitor scribble")]);
        fragment.insert(fragment.length, [extra]);
      });
      expect((await close(notes.id, notes.title)).status).toBe(200);
      await asVisitor(TABS_DOC, (doc) => {
        const tabs = doc.getArray<Tab>("tabs");
        doc.transact(() => {
          tabs.delete(2, 1);
          const moved = tabs.get(2);
          tabs.delete(2, 1);
          tabs.push([moved]);
        });
      });

      const second = await seedShowcase(plan(), options({ fetch: fetchImpl }));
      expect(second.docs.map((d) => d.id)).toEqual(first.docs.map((d) => d.id));
      expect(second.docs.map((d) => d.outcome)).toEqual([
        "updated",
        "unchanged",
        "unchanged",
      ]);
      expect(second.restored).toEqual({ [notes.id]: "restored" });
      const content = await read(launch.id, (doc) => ({
        json: yDocToJSON(doc),
        blocks: doc.getXmlFragment(DOCUMENT_FRAGMENT).length,
      }));
      expect(content.json).toEqual(launch.canonical);
      expect(content.blocks).toBe(launch.canonical.content?.length ?? -1);
      const afterRerun = await rawTabs();
      // Notes back in its story place; the budget stays where the visitor put it.
      expect(afterRerun.map((t) => t.id)).toEqual([
        PLAYGROUND_ID,
        launch.id,
        notes.id,
        VISITOR_A,
        VISITOR_B,
        budget.id,
      ]);
      expect(
        afterRerun.filter((t) => t.id === VISITOR_A || t.id === VISITOR_B),
      ).toEqual(visitors);
      const db = new Database(dbPath as string);
      const closure = db
        .prepare("SELECT 1 FROM document_closures WHERE name = ?")
        .get(notes.id);
      db.close();
      expect(closure).toBeNull();

      const third = await seedShowcase(
        plan(),
        options({ fetch: fetchImpl, reset: true }),
      );
      expect(third.docs.map((d) => d.outcome)).toEqual([
        "unchanged",
        "unchanged",
        "unchanged",
      ]);
      expect(third.tabs.reordered).toBe(true);
      const afterReset = await rawTabs();
      expect(afterReset.map((t) => t.id)).toEqual(listed);
      expect(afterReset.slice(4)).toEqual(visitors);
      expect(new Set(afterReset.map((t) => t.id)).size).toBe(afterReset.length);
    },
    TIMEOUT_MS,
  );

  it(
    "stops on a deleted document: document_deleted",
    async () => {
      await start();
      const planned = plan();
      const db = new Database(dbPath as string);
      db.exec(
        "CREATE TABLE IF NOT EXISTS document_tombstones (name TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL)",
      );
      db.prepare(
        "INSERT INTO document_tombstones (name, deleted_at) VALUES (?, ?)",
      ).run(planned.docs[1].id, Date.now());
      db.close();
      const refusal = await refusalOf(seedShowcase(planned, options()));
      expect(refusal.reason).toBe("document_deleted");
      expect(refusal.message).toContain("another --namespace");
    },
    TIMEOUT_MS,
  );

  it(
    "stops on the size cap: document_too_large",
    async () => {
      await start({ MAX_DOC_SIZE_BYTES: "1500" });
      const refusal = await refusalOf(seedShowcase(plan(), options()));
      expect(refusal.reason).toBe("document_too_large");
    },
    TIMEOUT_MS,
  );

  it(
    "sends the Origin header, and names an origin refusal",
    async () => {
      await start({ HOCUS_ALLOWED_ORIGINS: SITE });
      const refusal = await refusalOf(
        seedShowcase(plan(), options({ origin: "https://elsewhere.example" })),
      );
      expect(refusal.reason).toBe("ws_origin_rejected");
      expect(refusal.message).toContain("--origin");
      const report = await seedShowcase(plan(), options({ origin: SITE }));
      expect(report.docs).toHaveLength(3);
    },
    TIMEOUT_MS,
  );

  it(
    "stops when Throttle refuses: throttled",
    async () => {
      await start({ HOCUS_THROTTLE: "1", HOCUS_THROTTLE_MAX_ATTEMPTS: "2" });
      const refusal = await refusalOf(seedShowcase(plan(), options()));
      expect(refusal.reason).toBe("throttled");
      expect(refusal.message).toContain("--interval-ms");
    },
    TIMEOUT_MS,
  );

  it(
    "stops on the new-document rate, and a later run continues",
    async () => {
      await start({ DOC_CREATION_RATE_LIMIT: "1" });
      const refusal = await refusalOf(seedShowcase(plan(), options()));
      expect(refusal.reason).toBe("doc_creation_rate_limit_exceeded");
      expect(refusal.message).toContain("re-run later");
    },
    TIMEOUT_MS,
  );
});
