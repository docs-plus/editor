/**
 * LK4a's derive queue against the real storage engine (offline revision
 * §4.3, §5.3, §5.4):
 * - **T22:** 1,000 stale documents shaped like `library-10k-linked` (a
 *   title, 10 headings and 20 document links each), never opened, drain
 *   through the queue, the protocol's `nextDerive` and `putDerived`, and
 *   the headless deriver. Reported per run with the duty cycle: here
 *   unthrottled (the app not focused); focused, the queue takes at most one
 *   document per 250 ms (`derive-queue.test.ts` checks the spacing), so
 *   1,000 documents take at least 250 s. The typing ratio (≤ 1.10, as T20)
 *   needs the queue in the library window's Web Worker in Electron.
 * - **Linked from on never-opened documents:** backlinks are right after
 *   the drain, and again after a `derive_version` change resets every
 *   document (the rebuild a restored or upgraded library goes through).
 * - Open documents are skipped until closed; an append between a job and
 *   its write answers `stale`, and the next pass derives the newer state.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import type { Library } from "@/desktop/storage/engine/library";
import { checkLibrary } from "@/desktop/storage/engine/repair";
import { readMeta } from "@/desktop/storage/engine/sql";
import { dispatch, type StorageOps } from "@/desktop/storage/protocol";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import {
  createDeriveQueue,
  DeriveCallError,
  type DeriveEvent,
  type DeriveQueueOptions,
  type DeriveSource,
} from "@/lib/links/derive-queue";
import { DERIVE_VERSION } from "@/lib/links/derive-version";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";
import {
  createRng,
  derivedSnapshot,
  invariantViolations,
  type Rng,
  rawDb,
  tocIdOf,
} from "@/tests/helpers/storage-repair";

let temp: ReturnType<typeof createTempDir>;
let host: ReturnType<typeof createTestHost>;
let library: Library;

const LIB = () => join(temp.dir, "lib");

beforeEach(() => {
  temp = createTempDir();
  host = createTestHost(createClock());
  library = openTestLibrary(LIB(), host);
});
afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

/** One storage call through the worker's dispatcher, as main forwards it. */
async function call<K extends "nextDerive" | "putDerived">(
  op: K,
  args: StorageOps[K]["args"],
): Promise<StorageOps[K]["result"]> {
  const reply = dispatch(library, { id: 0, op, args } as never);
  if (!reply.ok)
    throw new DeriveCallError(reply.error.message, reply.error.code);
  return reply.value as StorageOps[K]["result"];
}

const source: DeriveSource = {
  next: (skip) => call("nextDerive", { skip: [...skip] }),
  put: (docId, atSeq, rows) => call("putDerived", { docId, atSeq, rows }),
};

function runQueue(options: Partial<DeriveQueueOptions> = {}) {
  const events: DeriveEvent[] = [];
  const queue = createDeriveQueue({
    source,
    focused: false,
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { queue, events };
}

const CLEAN = {
  headSeqRaised: 0,
  sizeFixed: 0,
  violations: [],
  orphanBlobRows: 0,
};

const text = (value: string, href?: string): JSONContent =>
  href
    ? {
        type: "text",
        text: value,
        marks: [{ type: "hyperlink", attrs: { href } }],
      }
    : { type: "text", text: value };

/** `library-10k-linked`'s shape: a title, `headings` sections, `links` links. */
function documentJson(
  rng: Rng,
  title: string,
  targets: readonly string[],
  headings: number,
  links: number,
): JSONContent {
  const content: JSONContent[] = [
    {
      type: "heading",
      attrs: { level: 1, "data-toc-id": tocIdOf(rng) },
      content: [text(title)],
    },
  ];
  for (let section = 0; section < headings; section += 1) {
    content.push({
      type: "heading",
      attrs: { level: 2 + (section % 3), "data-toc-id": tocIdOf(rng) },
      content: [text(`Section ${section}`)],
    });
    for (let n = section; n < links; n += headings)
      content.push({
        type: "paragraph",
        content: [
          text(`Point ${n} rests on `),
          text(`source ${n}`, `tinydocy:doc/${targets[n] ?? rng.hex32()}`),
          text(", which says more."),
        ],
      });
  }
  return { type: "doc", content };
}

/**
 * `count` never-opened documents with content and no derived rows, in one
 * transaction (as an import or a restore leaves them). Every 10th links to
 * the first, so the first has backlinks.
 */
function seedStale(count: number, headings = 10, links = 20) {
  const db = rawDb(library);
  const rng = createRng(22);
  const keys = Array.from({ length: count }, () => rng.hex32());
  const insertDoc = db.prepare(
    `INSERT INTO docs (id, created_at, modified_at, lineage, link_key)
       VALUES (?, 0, 0, ?, ?)`,
  );
  const insertRow = db.prepare(
    "INSERT INTO updates (doc_id, data, origin, created_at) VALUES (?, ?, 'restore', 0)",
  );
  const setHead = db.prepare(
    "UPDATE docs SET head_seq = ?, size_bytes = ? WHERE id = ?",
  );
  const schema = getHeadlessSchema();
  const ids: string[] = [];
  let linkingToFirst = 0;
  db.exec("BEGIN");
  for (let i = 0; i < count; i += 1) {
    const id = `doc-${String(i).padStart(4, "0")}`;
    ids.push(id);
    insertDoc.run(id, crypto.randomUUID(), keys[i] as string);
    const targets = Array.from(
      { length: links },
      // Never the first document, except where it is meant to be.
      (_, n) => keys[1 + ((i + n * 7) % (count - 1))] as string,
    );
    if (i > 0 && i % 10 === 0) {
      targets[0] = keys[0] as string;
      linkingToFirst += 1;
    }
    const ydoc = prosemirrorJSONToYDoc(
      schema,
      documentJson(rng, `Document ${i}`, targets, headings, links),
      "default",
    );
    const update = Y.encodeStateAsUpdate(ydoc);
    const seq = insertRow.run(id, update).lastInsertRowid;
    setHead.run(seq, update.byteLength, id);
  }
  db.exec("COMMIT");
  return { ids, keys, linkingToFirst };
}

function violations() {
  return invariantViolations(rawDb(library), new Map(), (id) =>
    library.stateOf(id),
  );
}

describe("T22: the derive queue drains a never-opened library", () => {
  test("1,000 stale documents, unthrottled, through the protocol", async () => {
    const { ids, keys, linkingToFirst } = seedStale(1000);
    expect(library.nextStale()).not.toBeNull();

    const started = performance.now();
    const { queue, events } = runQueue();
    await queue.idle();
    const ms = performance.now() - started;

    expect(events.filter((event) => event.type === "ok")).toHaveLength(1000);
    expect(queue.failed.size).toBe(0);
    expect(library.nextStale()).toBeNull();
    // I7: every document's rows equal a fresh derive of its state.
    expect(violations()).toEqual([]);
    expect(checkLibrary(rawDb(library), host, host.now())).toEqual(CLEAN);

    const db = rawDb(library);
    expect(Number(db.prepare("SELECT COUNT(*) AS n FROM links").get()?.n)).toBe(
      20 * 1000,
    );
    expect(
      Number(db.prepare("SELECT COUNT(*) AS n FROM doc_headings").get()?.n),
    ).toBe(11 * 1000);
    expect(
      db.prepare("SELECT title, snippet FROM docs WHERE id = ?").get(ids[3]),
    ).toEqual({
      title: "Document 3",
      snippet: expect.stringMatching(/^Section 0 Point 0 rests on source 0, /),
    });
    // Linked from on a document nobody opened.
    expect(library.backlinks(keys[0] as string)).toHaveLength(linkingToFirst);

    const perDoc = events
      .flatMap((event) => (event.type === "ok" ? [event.ms] : []))
      .sort((a, b) => a - b);
    console.info(
      `T22 (${process.platform}, unthrottled): 1000 documents in ${ms.toFixed(0)} ms, ` +
        `${(ms / 1000).toFixed(2)} ms each; derive + write median ${perDoc[500]?.toFixed(2)} ms, ` +
        `p95 ${perDoc[950]?.toFixed(2)} ms. Focused duty cycle: 1 per 250 ms (≥ 250 s).`,
    );
  }, 120_000);
});

describe("LK4a: Linked from for never-opened documents", () => {
  test("a derive_version change re-derives everything to the same rows", async () => {
    const { keys, linkingToFirst } = seedStale(40, 3, 6);
    expect(linkingToFirst).toBe(3);
    await runQueue().queue.idle();
    const healthy = derivedSnapshot(rawDb(library));
    expect(readMeta(rawDb(library), "derive_version")).toBe(
      String(DERIVE_VERSION),
    );

    // A build whose deriver changed: every document goes stale at open.
    library.shutdown();
    library = openTestLibrary(LIB(), host, {
      deriveVersion: DERIVE_VERSION + 1,
    });
    expect(readMeta(rawDb(library), "derive_version")).toBe(
      String(DERIVE_VERSION + 1),
    );
    expect(
      Number(
        rawDb(library)
          .prepare("SELECT COUNT(*) AS n FROM docs WHERE derived_seq IS NULL")
          .get()?.n,
      ),
    ).toBe(40);
    const { queue, events } = runQueue();
    await queue.idle();
    expect(events.filter((event) => event.type === "ok")).toHaveLength(40);
    expect(derivedSnapshot(rawDb(library))).toEqual(healthy);
    expect(library.backlinks(keys[0] as string)).toHaveLength(linkingToFirst);

    // The same version again resets nothing.
    library.shutdown();
    library = openTestLibrary(LIB(), host, {
      deriveVersion: DERIVE_VERSION + 1,
    });
    expect(library.nextStale()).toBeNull();
  });

  test("an open document waits until its window closes it", async () => {
    const { ids } = seedStale(3, 1, 1);
    const held = ids[1] as string;
    library.load(held, "window-1");
    const { queue } = runQueue();
    await queue.idle();
    expect(library.nextStale()).toBeNull();
    expect(
      rawDb(library)
        .prepare("SELECT derived_seq FROM docs WHERE id = ?")
        .get(held),
    ).toEqual({ derived_seq: null });

    library.close(held, "window-1");
    queue.wake();
    await queue.idle();
    expect(violations()).toEqual([]);
    expect(
      rawDb(library)
        .prepare("SELECT derived_seq FROM docs WHERE id = ?")
        .get(held)?.derived_seq,
    ).not.toBeNull();
  });

  test("an append between the job and its write: stale, then the newer state", async () => {
    const { ids } = seedStale(1, 1, 1);
    const id = ids[0] as string;
    let raced = false;
    const racing: DeriveSource = {
      next: source.next,
      async put(docId, atSeq, rows) {
        if (!raced) {
          raced = true;
          library.load(docId, "main");
          const ydoc = new Y.Doc();
          Y.applyUpdate(ydoc, library.stateOf(docId));
          const before = Y.encodeStateVector(ydoc);
          const title = ydoc.getXmlFragment("default").get(0) as Y.XmlElement;
          (title.get(0) as Y.XmlText).insert(0, "Renamed ");
          library.append(docId, "main", {
            origin: "local",
            update: Y.encodeStateAsUpdate(ydoc, before),
          });
          library.close(docId, "main");
        }
        return source.put(docId, atSeq, rows);
      },
    };
    const { queue, events } = runQueue({ source: racing });
    await queue.idle();
    expect(events.map((event) => event.type)).toEqual(["stale", "ok"]);
    expect(
      rawDb(library).prepare("SELECT title FROM docs WHERE id = ?").get(id),
    ).toEqual({ title: "Renamed Document 0" });
    expect(violations()).toEqual([]);
  });

  test("a document that doesn't fit the schema is skipped, never looped", async () => {
    const { ids } = seedStale(3, 1, 1);
    const bad = ids[1] as string;
    const ydoc = new Y.Doc();
    ydoc.getXmlFragment("default").insert(0, [new Y.XmlElement("hologram")]);
    library.load(bad, "main");
    library.append(bad, "main", {
      origin: "local",
      update: Y.encodeStateAsUpdate(ydoc),
    });
    library.close(bad, "main");
    const { queue, events } = runQueue();
    await queue.idle();
    expect([...queue.failed]).toEqual([bad]);
    expect(events.filter((event) => event.type === "ok")).toHaveLength(2);
    expect(library.nextStale()).toBe(bad);
  });
});

describe("nextDerive", () => {
  test("reads the job's head_seq with its content, and claims nothing", () => {
    const { ids } = seedStale(2, 1, 1);
    const job = library.nextDerive();
    expect(job?.docId).toBe(ids[0] as string);
    expect(job?.atSeq).toBe(
      Number(
        rawDb(library)
          .prepare("SELECT head_seq FROM docs WHERE id = ?")
          .get(ids[0])?.head_seq,
      ),
    );
    expect(job?.updates).toHaveLength(1);
    // Not claimed: a window can still open it.
    expect(library.isOpen(ids[0] as string)).toBe(false);
  });

  test("pages past any number of skipped ids", () => {
    const { ids } = seedStale(150, 1, 1);
    const skip = ids.slice(0, 140);
    expect(library.nextDerive(skip)?.docId).toBe(ids[140] as string);
    expect(library.nextDerive(ids)).toBeNull();
  });

  test("a read-only library hands out no jobs, and its refusal stops the queue", async () => {
    seedStale(2, 1, 1);
    const job = library.nextDerive();
    if (!job) throw new Error("no job");
    library.shutdown();
    // A library from a newer build opens read-only (library_too_new).
    library = openTestLibrary(LIB(), host, { formatVersion: 1 });
    expect(library.status.readOnly).toBe("library_too_new");
    expect(library.nextDerive()).toBeNull();

    // Even handed a job, the write is refused for the whole library, and
    // the queue stops instead of deriving every document for nothing.
    let looks = 0;
    const handed: DeriveSource = {
      async next() {
        looks += 1;
        return looks === 1 ? job : null;
      },
      put: source.put,
    };
    const { queue, events } = runQueue({ source: handed });
    await queue.idle();
    expect(events).toEqual([
      {
        type: "refused",
        code: "library_too_new",
        reason: "DeriveCallError: library_too_new",
      },
    ]);
    queue.wake();
    await queue.idle();
    expect(looks).toBe(1);
  });
});
