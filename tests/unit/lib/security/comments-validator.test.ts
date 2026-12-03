/**
 * The server comments validator's refusal matrix (comments design §7.3,
 * §7.4, §7.7, §10, P4.2f-2): `lib/comments/validate.ts` on bare updates,
 * and the Hocus document guard around it (caps, rates, modes, orphans).
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { checkEntry } from "@/lib/comments/entry-check";
import { SERVER_LIMITS } from "@/lib/comments/limits";
import { readThreads } from "@/lib/comments/threads";
import {
  COMMENT_VALUE_SWEEP_ORIGIN,
  type CommentsMode,
  type CommentTally,
  checkCommentUpdate,
  findInvalidKeys,
  findOrphanKeys,
  findStrayValueKeys,
  parseCommentsMode,
  tallyComments,
  trackComments,
  watchCommentValues,
} from "@/lib/comments/validate";
import {
  COMMENT_RATE,
  COMMENTS_FULL,
  DocumentGuard,
  inspectUpdate,
  SCHEMA_REJECTED,
} from "@/lib/security/hocus-document-guard";
import {
  encodeUpdate,
  type Struct as RawStruct,
} from "@/tests/helpers/raw-yjs-update";
import { budget } from "@/tests/helpers/time-budget";

const NOW = Date.UTC(2026, 11, 1);
const SHARE = "share:0b0e0f6a-8c1d-4e2f-9a3b-4c5d6e7f8a9b";
const T1 = "T".repeat(21) + "1";
const T2 = "T".repeat(21) + "2";
const M1 = "M".repeat(21) + "1";
const ALICE = { id: "A".repeat(22), n: "Alice", k: "#64B5F6" };
const BOB = { id: "B".repeat(22), n: "Bob", k: "#64B5F6" };

const head = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  q: "quoted text",
  c: NOW,
  au: ALICE,
  ...extra,
});
const message = (extra: Record<string, unknown> = {}) => ({
  au: ALICE,
  b: "Hello",
  c: NOW,
  ...extra,
});

/** A server copy with some text, and a client synced to it. */
function pair(seed?: (doc: Y.Doc) => void) {
  const server = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("some text to quote")]);
  server.getXmlFragment("default").insert(0, [paragraph]);
  seed?.(server);
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  return { server, client };
}

const textOf = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;

function anchors(doc: Y.Doc) {
  const text = textOf(doc);
  const at = (index: number) =>
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(text, index),
    );
  return { s: at(0), e: at(4) };
}

function updateOf(doc: Y.Doc, change: () => void): Uint8Array {
  const updates: Uint8Array[] = [];
  const listen = (update: Uint8Array) => updates.push(update);
  doc.on("update", listen);
  try {
    doc.transact(change);
  } finally {
    doc.off("update", listen);
  }
  return Y.mergeUpdates(updates);
}

const comments = (doc: Y.Doc) => doc.getMap<unknown>("comments");

/** A full thread: head, anchors and its opening message. */
function writeThread(doc: Y.Doc, tid = T1, author = ALICE) {
  const map = comments(doc);
  map.set(`t:${tid}`, head({ au: author }));
  map.set(`a:${tid}`, anchors(doc));
  map.set(`m:${tid}:${tid}`, message({ au: author }));
}

const verdict = (
  update: Uint8Array,
  server: Y.Doc,
  mode: CommentsMode = "on",
  limits = SERVER_LIMITS,
) => {
  const result = checkCommentUpdate(update, server, { now: NOW, mode, limits });
  return result.ok ? "ok" : `${result.code}:${result.reason}`;
};

describe("comments validator: refusal matrix (§7.3)", () => {
  it("accepts a valid thread, reply, resolve, re-anchor and delete", () => {
    const { server, client } = pair();
    const steps = [
      () => writeThread(client),
      () => comments(client).set(`m:${T1}:${M1}`, message({ au: BOB })),
      () => comments(client).set(`s:${T1}`, { r: true, at: NOW, by: BOB }),
      () => comments(client).set(`a:${T1}`, anchors(client)),
      () =>
        comments(client).set(
          `m:${T1}:${M1}`,
          message({ au: BOB, b: "Edited", ed: NOW }),
        ),
      () =>
        comments(client).set(`m:${T1}:${M1}`, { au: BOB, c: NOW, del: true }),
      () => {
        for (const key of [...comments(client).keys()])
          comments(client).delete(key);
      },
    ];
    for (const step of steps) {
      const update = updateOf(client, step);
      expect(verdict(update, server)).toBe("ok");
      Y.applyUpdate(server, update);
    }
    expect(comments(server).size).toBe(0);
  });

  const refusals: [string, (doc: Y.Doc) => void, string][] = [
    [
      "a nested Y type",
      (doc) => comments(doc).set(`t:${T1}`, new Y.Map()),
      "schema_rejected:content_type",
    ],
    [
      "binary content",
      (doc) => comments(doc).set(`t:${T1}`, new Uint8Array([1, 2])),
      "schema_rejected:content_type",
    ],
    [
      "a bad key",
      (doc) => comments(doc).set("t:short", head()),
      "schema_rejected:key",
    ],
    [
      "an unknown field",
      (doc) => comments(doc).set(`t:${T1}`, head({ x: 1 })),
      "schema_rejected:shape",
    ],
    [
      "a future head version",
      (doc) => comments(doc).set(`t:${T1}`, head({ v: 2 })),
      "schema_rejected:version",
    ],
    [
      "an oversized body",
      (doc) =>
        comments(doc).set(`m:${T1}:${T1}`, message({ b: "x".repeat(2001) })),
      "schema_rejected:body",
    ],
    [
      "an oversized quote",
      (doc) => comments(doc).set(`t:${T1}`, head({ q: "q".repeat(301) })),
      "schema_rejected:quote",
    ],
    [
      "an oversized name",
      (doc) =>
        comments(doc).set(
          `t:${T1}`,
          head({ au: { ...ALICE, n: "n".repeat(41) } }),
        ),
      "schema_rejected:author",
    ],
    [
      "an unknown colour",
      (doc) =>
        comments(doc).set(
          `t:${T1}`,
          head({ au: { ...ALICE, k: "red;background:url(x)" } }),
        ),
      "schema_rejected:author",
    ],
    [
      "bidi characters",
      (doc) => comments(doc).set(`m:${T1}:${T1}`, message({ b: "abc‮def" })),
      "schema_rejected:body",
    ],
    [
      "a name-based anchor",
      (doc) => {
        const named = Y.encodeRelativePosition(
          Y.createRelativePositionFromTypeIndex(doc.getText("x"), 0),
        );
        comments(doc).set(`a:${T1}`, { s: named, e: named });
      },
      "schema_rejected:anchor",
    ],
    [
      "an anchor over 64 bytes",
      (doc) =>
        comments(doc).set(`a:${T1}`, {
          s: new Uint8Array(65),
          e: new Uint8Array(65),
        }),
      "schema_rejected:anchor",
    ],
    [
      "a time from the future",
      (doc) =>
        comments(doc).set(`t:${T1}`, head({ c: NOW + 25 * 3600 * 1000 })),
      "schema_rejected:time",
    ],
    [
      "an ancient time",
      (doc) => comments(doc).set(`t:${T1}`, head({ c: Date.UTC(2025, 0, 1) })),
      "schema_rejected:time",
    ],
  ];

  for (const [what, write, expected] of refusals)
    it(`refuses ${what}`, () => {
      const { server, client } = pair();
      expect(
        verdict(
          updateOf(client, () => write(client)),
          server,
        ),
      ).toBe(expected);
    });

  it("refuses a string or a format in the comments root", () => {
    const doc = new Y.Doc();
    const update = updateOf(doc, () => doc.getText("comments").insert(0, "x"));
    // A text root encodes no key: an array-style insert.
    expect(verdict(update, new Y.Doc())).toBe("schema_rejected:map_shape");
  });

  it("refuses an array-style insert into the map root", () => {
    const doc = new Y.Doc();
    const update = updateOf(doc, () => doc.getArray("comments").push([head()]));
    expect(verdict(update, new Y.Doc())).toBe("schema_rejected:map_shape");
  });

  it("refuses writes into a nested type already stored", () => {
    const { server, client } = pair((doc) =>
      comments(doc).set("legacy", new Y.Map()),
    );
    const nested = comments(client).get("legacy") as Y.Map<unknown>;
    const update = updateOf(client, () => nested.set("k", 1));
    expect(verdict(update, server)).toBe("schema_rejected:nested");
  });

  it("refuses overwriting a head, on the server or in the update", () => {
    const { server, client } = pair();
    const created = updateOf(client, () => writeThread(client));
    Y.applyUpdate(server, created);
    const overwrite = updateOf(client, () =>
      comments(client).set(`t:${T1}`, head({ q: "changed" })),
    );
    expect(verdict(overwrite, server)).toBe("schema_rejected:head_overwrite");
  });

  it("reads an overwrite's key from the origin chain on the server", () => {
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client)),
    );
    // Overwrites encode an origin, not a key: the key must come from the
    // server's item, so a forged body can't pass as another key.
    const forged = updateOf(client, () =>
      comments(client).set(`m:${T1}:${T1}`, message({ au: BOB })),
    );
    const { structs } = Y.decodeUpdate(forged);
    expect((structs[0] as Y.Item).parentSub).toBeNull();
    expect(verdict(forged, server)).toBe("schema_rejected:message_overwrite");
    const synced = new Y.Doc();
    Y.applyUpdate(synced, Y.encodeStateAsUpdate(server));
    const time = updateOf(synced, () =>
      comments(synced).set(`m:${T1}:${T1}`, message({ c: NOW - 1 })),
    );
    expect(verdict(time, server)).toBe("schema_rejected:message_overwrite");
  });

  it("checks the value an overwrite writes under the origin's key", () => {
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client)),
    );
    // A head's shape under an anchor key: refused by the key's type.
    const update = updateOf(client, () =>
      comments(client).set(`a:${T1}`, head()),
    );
    expect(verdict(update, server)).toBe("schema_rejected:shape");
  });

  it("fails closed on comment values whose key isn't known yet", () => {
    const offline = new Y.Doc();
    comments(offline).set(`s:${T1}`, { r: true, at: NOW, by: ALICE });
    const pending = updateOf(offline, () =>
      comments(offline).set(`s:${T1}`, { r: false, at: NOW, by: ALICE }),
    );
    expect(verdict(pending, new Y.Doc())).toBe(
      "comments_unresolved:unresolved",
    );
  });

  it("never counts a delete toward a cap", () => {
    const limits = { ...SERVER_LIMITS, threads: 1 };
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client, T1)),
    );
    Y.applyUpdate(
      server,
      Y.encodeStateAsUpdate(
        (() => {
          const other = new Y.Doc();
          Y.applyUpdate(other, Y.encodeStateAsUpdate(server));
          writeThread(other, T2, BOB);
          return other;
        })(),
      ),
    );
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    expect(tallyComments(comments(server)).threads).toBe(2);
    const removal = updateOf(client, () => comments(client).delete(`t:${T2}`));
    expect(verdict(removal, server, "on", limits)).toBe("ok");
  });
});

describe("comments validator: caps (§7.3)", () => {
  it("refuses the thread past the cap with comments_full", () => {
    const limits = { ...SERVER_LIMITS, threads: 1 };
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client, T1)),
    );
    const second = updateOf(client, () => writeThread(client, T2));
    expect(verdict(second, server, "on", limits)).toBe("comments_full:threads");
  });

  it("counts net live keys: create-and-delete in one update passes", () => {
    const limits = { ...SERVER_LIMITS, threads: 1 };
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client, T1)),
    );
    const swap = updateOf(client, () => {
      for (const key of [...comments(client).keys()])
        comments(client).delete(key);
      writeThread(client, T2);
    });
    expect(verdict(swap, server, "on", limits)).toBe("ok");
  });

  it("caps messages per thread and per document", () => {
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client)),
    );
    const reply = updateOf(client, () =>
      comments(client).set(`m:${T1}:${M1}`, message()),
    );
    expect(
      verdict(reply, server, "on", { ...SERVER_LIMITS, messagesPerThread: 1 }),
    ).toBe("comments_full:messagesPerThread");
    expect(
      verdict(reply, server, "on", { ...SERVER_LIMITS, messages: 1 }),
    ).toBe("comments_full:messages");
  });

  it("caps bytes, but never refuses a re-anchor or a resolve", () => {
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client)),
    );
    const bytes = tallyComments(comments(server)).bytes;
    const limits = { ...SERVER_LIMITS, bytes };
    const reply = updateOf(client, () =>
      comments(client).set(`m:${T1}:${M1}`, message()),
    );
    expect(verdict(reply, server, "on", limits)).toBe("comments_full:bytes");
    const { s, e } = anchors(client);
    const reanchor = updateOf(client, () =>
      comments(client).set(`a:${T1}`, { s, e, ps: s, pe: e }),
    );
    expect(verdict(reanchor, server, "on", limits)).toBe("ok");
    const resolve = updateOf(client, () =>
      comments(client).set(`s:${T1}`, { r: true, at: NOW, by: ALICE }),
    );
    expect(verdict(resolve, server, "on", limits)).toBe("ok");
  });
});

describe("comments validator: HOCUS_COMMENTS modes (§7.7)", () => {
  it("parses the mode, defaulting to off", () => {
    expect(parseCommentsMode(undefined)).toBe("off");
    expect(parseCommentsMode("bogus")).toBe("off");
    expect(parseCommentsMode(" ON ")).toBe("on");
    expect(parseCommentsMode("readonly")).toBe("readonly");
  });

  function stored() {
    const { server, client } = pair();
    Y.applyUpdate(
      server,
      updateOf(client, () => writeThread(client)),
    );
    return { server, client };
  }

  it("readonly refuses new threads, messages and edits; passes the rest", () => {
    const { server } = stored();
    const cases: [(doc: Y.Doc) => void, string][] = [
      [(doc) => writeThread(doc, T2), "schema_rejected:comments_readonly"],
      [
        (doc) => comments(doc).set(`m:${T1}:${M1}`, message()),
        "schema_rejected:comments_readonly",
      ],
      [
        (doc) =>
          comments(doc).set(`m:${T1}:${T1}`, message({ b: "x", ed: NOW })),
        "schema_rejected:comments_readonly",
      ],
      [
        (doc) => comments(doc).set(`s:${T1}`, { r: true, at: NOW, by: ALICE }),
        "ok",
      ],
      [(doc) => comments(doc).set(`a:${T1}`, anchors(doc)), "ok"],
      [
        (doc) =>
          comments(doc).set(`m:${T1}:${T1}`, { au: ALICE, c: NOW, del: true }),
        "ok",
      ],
      [(doc) => comments(doc).delete(`t:${T1}`), "ok"],
    ];
    for (const [change, expected] of cases) {
      // Each case on a fresh client, against the unchanged server.
      const fresh = new Y.Doc();
      Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
      expect(
        verdict(
          updateOf(fresh, () => change(fresh)),
          server,
          "readonly",
        ),
      ).toBe(expected);
    }
  });

  it("off refuses every write except deletes", () => {
    const { server, client } = stored();
    const map = comments(client);
    expect(
      verdict(
        updateOf(client, () =>
          map.set(`s:${T1}`, { r: true, at: NOW, by: ALICE }),
        ),
        server,
        "off",
      ),
    ).toBe("schema_rejected:comments_off");
    expect(
      verdict(
        updateOf(client, () =>
          map.set(`m:${T1}:${T1}`, { au: ALICE, c: NOW, del: true }),
        ),
        server,
        "off",
      ),
    ).toBe("ok");
    expect(
      verdict(
        updateOf(client, () => map.delete(`t:${T1}`)),
        server,
        "off",
      ),
    ).toBe("ok");
  });
});

describe("comment counts and orphans", () => {
  it("tracks live counts through adds, overwrites and deletes", () => {
    const doc = pair().server;
    const map = comments(doc);
    const tally = tallyComments(map);
    const stop = trackComments(map, tally);
    writeThread(doc);
    map.set(`m:${T1}:${M1}`, message({ b: "A longer reply" }));
    map.set(`m:${T1}:${M1}`, message({ b: "Short", ed: NOW }));
    map.delete(`a:${T1}`);
    expect(tally).toEqual(tallyComments(map));
    expect(tally.messages).toBe(2);
    expect(tally.perThread.get(T1)).toBe(2);
    stop();
    map.delete(`t:${T1}`);
    expect(tally.threads).toBe(1);
  });

  it("finds anchors, status and messages without a head", () => {
    const doc = pair().server;
    writeThread(doc, T1);
    comments(doc).set(`m:${T2}:${M1}`, message());
    comments(doc).set(`s:${T2}`, { r: true, at: NOW, by: ALICE });
    expect(findOrphanKeys(comments(doc)).sort()).toEqual([
      `m:${T2}:${M1}`,
      `s:${T2}`,
    ]);
  });
});

describe("DocumentGuard comments (§7.3, §7.4)", () => {
  function frame(name: string, syncType: number, update: Uint8Array) {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, name);
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, syncType);
    encoding.writeVarUint8Array(encoder, update);
    return encoding.toUint8Array(encoder);
  }

  async function setup(mode: CommentsMode, seed?: (doc: Y.Doc) => void) {
    const clock = { now: NOW };
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: mode,
      commentRates: { threadsPerMinute: 2, messagesPerMinute: 3 },
      now: () => clock.now,
    });
    const { server, client } = pair(seed);
    await guard.afterLoadDocument({
      document: server,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    const connection = {};
    // A fresh client per frame: a refused update would leave a clock gap
    // that holds the same client's later updates pending on the server.
    const send = async (
      change: (doc: Y.Doc) => void,
      syncType = 2,
      on: object = connection,
    ) => {
      const fresh = new Y.Doc();
      Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
      const update = updateOf(fresh, () => change(fresh));
      await guard.beforeHandleMessage({
        documentName: SHARE,
        update: frame(SHARE, syncType, update),
        requestHeaders: new Headers(),
        document: server,
        connection: on,
      } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);
      Y.applyUpdate(server, update);
    };
    void client;
    return { guard, server, send, clock };
  }

  async function quiet<T>(run: () => Promise<T>) {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const outcome = await run().then(
        () => "passed" as const,
        (error: unknown) => error,
      );
      return {
        outcome,
        events: warn.mock.calls.map((call) => JSON.parse(String(call[0]))),
      };
    } finally {
      warn.mockRestore();
    }
  }

  it("is off by default: refuses a new thread, logs no content", async () => {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
    });
    const { server, client } = pair();
    const update = updateOf(client, () => writeThread(client));
    const result = await quiet(() =>
      guard.beforeHandleMessage({
        documentName: SHARE,
        update: frame(SHARE, 2, update),
        requestHeaders: new Headers(),
        document: server,
      } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]),
    );
    expect(result.outcome).toEqual(SCHEMA_REJECTED);
    expect(result.events).toEqual([
      expect.objectContaining({
        event: "ws_comment_rejected",
        code: "schema_rejected",
        reason: "comments_off",
      }),
    ]);
    expect(JSON.stringify(result.events)).not.toContain("quoted text");
  });

  it("ignores updates that don't touch comments, in any mode", async () => {
    const { send } = await setup("off");
    const typed = await quiet(() => send((doc) => textOf(doc).insert(0, "x")));
    expect(typed.outcome).toBe("passed");
  });

  it("refuses a cap with comments_full (4409) from live counts", async () => {
    const { send } = await setup("on", (doc) => {
      for (let index = 0; index < SERVER_LIMITS.threads; index++)
        writeThread(doc, `${String(index).padStart(21, "0")}x`);
    });
    const result = await quiet(() => send((doc) => writeThread(doc, T1)));
    expect(result.outcome).toEqual(COMMENTS_FULL);
    expect(result.events[0]).toMatchObject({
      event: "ws_comment_rejected",
      code: "comments_full",
      reason: "threads",
    });
  });

  it("rates new threads and messages per connection, exempting the catch-up", async () => {
    const { send, clock } = await setup("on");
    const thread = (tid: string) => (doc: Y.Doc) => writeThread(doc, tid);
    const tid = (n: number) => `${String(n).padStart(21, "0")}t`;
    // The first step 2 carries offline work: capped, never rated.
    await send((doc) => {
      for (let n = 0; n < 5; n++) writeThread(doc, tid(n));
    }, 1);
    await send(thread(tid(10)));
    await send(thread(tid(11)));
    const over = await quiet(() => send(thread(tid(12))));
    expect(over.outcome).toEqual(COMMENT_RATE);
    expect(over.events[0]).toMatchObject({
      event: "ws_comment_rate",
      over: "threads",
    });
    // Another connection has its own window; a later step 2 counts.
    expect((await quiet(() => send(thread(tid(13)), 2, {}))).outcome).toBe(
      "passed",
    );
    const later = await quiet(() => send(thread(tid(14)), 1));
    expect(later.outcome).toEqual(COMMENT_RATE);
    clock.now += 60_000;
    expect((await quiet(() => send(thread(tid(15))))).outcome).toBe("passed");
    // Re-anchors are never rated.
    for (let n = 0; n < 10; n++)
      await send((doc) => comments(doc).set(`a:${tid(15)}`, anchors(doc)));
  });

  it("deletes orphaned keys at load, in one update", async () => {
    const updates: Uint8Array[] = [];
    const { server } = await setup("on", (doc) => {
      writeThread(doc, T1);
      comments(doc).set(`m:${T2}:${M1}`, message());
      comments(doc).set(`a:${T2}`, anchors(doc));
      doc.on("update", (update: Uint8Array) => updates.push(update));
    });
    expect([...comments(server).keys()].sort()).toEqual(
      [`a:${T1}`, `m:${T1}:${T1}`, `t:${T1}`].sort(),
    );
    expect(updates).toHaveLength(1);
  });
});

/**
 * Review probe (P4.2f-2 blocker): an overwrite held pending (its origin
 * not on the server yet) used to pass any content; once the origin arrived
 * it integrated over the key unchecked.
 */
describe("pending and direct content of every type (§7.3)", () => {
  /** An offline head (O) and an overwrite of it (P) sent first. */
  function pendingOverwrite(make: (doc: Y.Doc) => void) {
    const client = new Y.Doc();
    comments(client).set(`t:${T1}`, head());
    const sv = Y.encodeStateVector(client);
    const origin = Y.encodeStateAsUpdate(client);
    make(client);
    return { origin, overwrite: Y.encodeStateAsUpdate(client, sv) };
  }

  const cases: [string, (doc: Y.Doc) => void][] = [
    [
      "a Y.Text",
      (doc) => comments(doc).set(`t:${T1}`, new Y.Text("x".repeat(5000))),
    ],
    ["a Y.Map", (doc) => comments(doc).set(`t:${T1}`, new Y.Map())],
    [
      "a nested Y.Array with values",
      (doc) => {
        const list = new Y.Array<unknown>();
        comments(doc).set(`t:${T1}`, list);
        list.push([head(), head()]);
      },
    ],
    ["binary", (doc) => comments(doc).set(`t:${T1}`, new Uint8Array(4096))],
    ["a plain value", (doc) => comments(doc).set(`t:${T1}`, head({ q: "x" }))],
  ];

  for (const [what, make] of cases)
    it(`refuses ${what} pending on an origin the server lacks, in every mode`, () => {
      for (const mode of ["on", "readonly", "off"] as const) {
        const server = new Y.Doc();
        const { origin, overwrite } = pendingOverwrite(make);
        expect(verdict(overwrite, server, mode)).toBe(
          "comments_unresolved:unresolved",
        );
        // And the origin alone is still a valid head.
        expect(verdict(origin, server, "on")).toBe("ok");
      }
    });

  it("refuses a pending embed (never editor content)", () => {
    const client = new Y.Doc();
    client.getText("scratch").insert(0, "x");
    const sv = Y.encodeStateVector(client);
    client.getText("scratch").insertEmbed(1, { evil: true });
    const update = Y.encodeStateAsUpdate(client, sv);
    expect(verdict(update, new Y.Doc())).toBe("comments_unresolved:unresolved");
  });

  it("lets pending editor content through (the resume race)", () => {
    const { server, client } = pair();
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(client));
    textOf(offline).insert(0, "offline ");
    const sv = Y.encodeStateVector(offline);
    textOf(offline).insert(8, "typed");
    textOf(offline).format(0, 3, { bold: true });
    offline
      .getXmlFragment("default")
      .insert(1, [new Y.XmlElement("paragraph")]);
    const typed = Y.encodeStateAsUpdate(offline, sv);
    expect(verdict(typed, server)).toBe("ok");
  });

  it("refuses the same content written directly", () => {
    const direct: [string, (doc: Y.Doc) => void, string][] = [
      [
        "Y.Text",
        (doc) => comments(doc).set(`t:${T1}`, new Y.Text("x")),
        "content_type",
      ],
      [
        "Y.Map",
        (doc) => comments(doc).set(`t:${T1}`, new Y.Map()),
        "content_type",
      ],
      [
        "binary",
        (doc) => comments(doc).set(`t:${T1}`, new Uint8Array(4)),
        "content_type",
      ],
      [
        "an embed in a text root",
        (doc) => doc.getText("comments").insertEmbed(0, { evil: true }),
        "map_shape",
      ],
    ];
    for (const [, write, reason] of direct) {
      const doc = new Y.Doc();
      expect(
        verdict(
          updateOf(doc, () => write(doc)),
          new Y.Doc(),
        ),
      ).toBe(`schema_rejected:${reason}`);
    }
  });
});

/** Review probe: lib0 decodes `__proto__` by assignment, setting the prototype. */
describe("prototype keys (§7.3)", () => {
  const T = `t:${T1}`;
  const viaJson = (json: string) => {
    const doc = new Y.Doc();
    return updateOf(doc, () => comments(doc).set(T, JSON.parse(json)));
  };

  it("refuses a head whose fields come from __proto__", () => {
    const inner = { ...head(), junk: "x".repeat(200_000) };
    const update = viaJson(`{"__proto__":${JSON.stringify(inner)}}`);
    expect(verdict(update, new Y.Doc())).toBe("schema_rejected:shape");
  });

  it("refuses __proto__ in a nested author", () => {
    const update = viaJson(
      JSON.stringify({ ...head(), au: "AU" }).replace(
        '"AU"',
        `{"__proto__":${JSON.stringify(ALICE)}}`,
      ),
    );
    expect(verdict(update, new Y.Doc())).toBe("schema_rejected:author");
  });

  it("refuses constructor and prototype keys", () => {
    // Yjs can't encode a value with its own `constructor` through map.set,
    // but lib0 decodes one: checked at the per-entry level.
    for (const key of ["constructor", "prototype"])
      expect(
        checkEntry(
          `t:${T1}`,
          { ...head(), [key]: 1 },
          {
            limits: SERVER_LIMITS,
            now: NOW,
          },
        ),
      ).toBe("shape");
  });
});

describe("the value sweep backstop (§7.3)", () => {
  /**
   * A struct no API writes: text content (allowed pending, as the editor's
   * own text is) whose origin is a comment value, so it would land under
   * that key once its origin arrives.
   */
  function forgedTextOverwrite(
    origin: Y.Item,
    client: number,
    clock: number,
  ): Uint8Array {
    const item = new Y.Item(
      Y.createID(client, clock),
      null,
      origin.lastId,
      null,
      null,
      null,
      null,
      // One character: a longer run is collected before it lands (#399,
      // `map-entry-shape.ts`), so the sweep never sees it.
      new Y.ContentString("!"),
    );
    const encoder = new Y.UpdateEncoderV1();
    encoding.writeVarUint(encoder.restEncoder, 1);
    encoding.writeVarUint(encoder.restEncoder, 1);
    encoder.writeClient(client);
    encoding.writeVarUint(encoder.restEncoder, item.id.clock);
    item.write(encoder, 0);
    encoding.writeVarUint(encoder.restEncoder, 0);
    return encoder.toUint8Array();
  }

  it("deletes a value Yjs released from pending that isn't a record", async () => {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: "on",
      now: () => NOW,
    });
    const { server } = pair();
    await guard.afterLoadDocument({
      document: server,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    const attacker = new Y.Doc();
    Y.applyUpdate(attacker, Y.encodeStateAsUpdate(server));
    const valid = updateOf(attacker, () => writeThread(attacker));
    const headItem = comments(attacker)._map.get(`t:${T1}`) as Y.Item;
    // At the first clock after the thread: it waits for those clocks, and
    // overlaps none of them (an overlap is refused outright).
    const forged = forgedTextOverwrite(
      headItem,
      attacker.clientID,
      Y.getState(attacker.store, attacker.clientID),
    );
    const send = (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, SHARE);
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(encoder, update);
      return guard
        .beforeHandleMessage({
          documentName: SHARE,
          update: encoding.toUint8Array(encoder),
          requestHeaders: new Headers(),
          document: server,
        } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0])
        .then(() => Y.applyUpdate(server, update));
    };
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      // The forged text passes as possible editor content and waits.
      await send(forged);
      expect(server.store.pendingStructs).not.toBeNull();
      // Its origin arrives as a valid thread: Yjs releases the text over
      // the head, and the sweep deletes it in the same turn.
      await send(valid);
      expect(comments(server).has(`t:${T1}`)).toBe(false);
      expect(findStrayValueKeys(comments(server))).toEqual([]);
      expect(() => readThreads(comments(server))).not.toThrow();
      expect(
        warn.mock.calls.map((call) => JSON.parse(String(call[0])).event),
      ).toContain("comments_post_apply_repair");
    } finally {
      warn.mockRestore();
    }
  });

  it("sweeps stray values a stored share holds when it loads", async () => {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: "on",
    });
    const { server } = pair((doc) => {
      writeThread(doc);
      comments(doc).set(`t:${T2}`, new Y.Text("legacy"));
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await guard.afterLoadDocument({
        document: server,
        documentName: SHARE,
      } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    } finally {
      warn.mockRestore();
    }
    expect(comments(server).has(`t:${T2}`)).toBe(false);
    expect(comments(server).has(`t:${T1}`)).toBe(true);
  });
});

describe("comments validator cost", () => {
  it("costs microseconds per keystroke and per comment write in a share with 300 threads", async () => {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: "on",
      now: () => NOW,
    });
    const { server, client } = pair((doc) => {
      for (let n = 0; n < 300; n++)
        writeThread(doc, `${String(n).padStart(21, "0")}b`);
    });
    await guard.afterLoadDocument({
      document: server,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    const frameOf = (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, SHARE);
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(encoder, update);
      return encoding.toUint8Array(encoder);
    };
    /** Checks then applies each update, as Hocus does; returns µs per check. */
    const timeChecks = async (updates: Uint8Array[]) => {
      let checking = 0;
      for (const update of updates) {
        const start = performance.now();
        await guard.beforeHandleMessage({
          documentName: SHARE,
          update: frameOf(update),
          requestHeaders: new Headers(),
          document: server,
        } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);
        checking += performance.now() - start;
        Y.applyUpdate(server, update);
      }
      return (checking / updates.length) * 1000;
    };
    const keystrokes = Array.from({ length: 500 }, () =>
      updateOf(client, () => textOf(client).insert(textOf(client).length, "x")),
    );
    // Replies to the existing threads: validated, counted, never recounted.
    const replies = Array.from({ length: 100 }, (_, n) =>
      updateOf(client, () =>
        comments(client).set(
          `m:${String(n).padStart(21, "0")}b:${M1}`,
          message({ b: `Reply ${n}` }),
        ),
      ),
    );
    const keystroke = await timeChecks(keystrokes);
    const reply = await timeChecks(replies);
    expect(tallyComments(comments(server)).messages).toBe(400);
    console.info(
      `[bench] share with 300 threads, checked then applied: ${keystroke.toFixed(1)} µs per keystroke, ${reply.toFixed(1)} µs per reply`,
    );
    expect(keystroke).toBeLessThan(budget(100));
    expect(reply).toBeLessThan(budget(500));
  });
});

/**
 * Review probe (fp.test.ts): element attributes are `ContentAny` map
 * entries of the element, so honest edits on elements the server doesn't
 * have yet looked like pending comment values. Items reached through a
 * nesting hop are never a root's direct value: they pass, in every mode.
 */
describe("honest editor edits on elements the server lacks (§7.3)", () => {
  /** The server has a title; the client adds an offline block first. */
  function offlineBlock() {
    const { server, client } = pair();
    const fragment = client.getXmlFragment("default");
    const offline = new Y.XmlElement("paragraph");
    offline.insert(0, [new Y.XmlText("offline")]);
    fragment.insert(1, [offline]);
    // Everything after this is sent before the block reaches the server.
    const sv = Y.encodeStateVector(client);
    const since = (change: () => void) => {
      client.transact(change);
      return Y.encodeStateAsUpdate(client, sv);
    };
    return { server, client, fragment, offline, since };
  }
  const element = (name: string, attrs: Record<string, unknown> = {}) => {
    const node = new Y.XmlElement(name);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value as string);
    return node;
  };

  const edits: [
    string,
    (fragment: Y.XmlFragment, offline: Y.XmlElement) => void,
  ][] = [
    [
      "a new heading after it (level, id)",
      (fragment) => {
        const heading = element("heading", { level: 2, id: "h-1" });
        heading.insert(0, [new Y.XmlText("Next")]);
        fragment.insert(2, [heading]);
      },
    ],
    [
      "an ordered list with a start",
      (fragment) => {
        const item = element("listItem");
        item.insert(0, [element("paragraph", { textAlign: "left" })]);
        const list = element("orderedList", { start: 3 });
        list.insert(0, [item]);
        fragment.insert(2, [list]);
      },
    ],
    [
      "a task item with checked",
      (fragment) => {
        const task = element("taskItem", { checked: true });
        task.insert(0, [element("paragraph")]);
        const list = element("taskList");
        list.insert(0, [task]);
        fragment.insert(2, [list]);
      },
    ],
    [
      "a table with colspan",
      (fragment) => {
        const cell = element("tableCell", { colspan: 2, rowspan: 1 });
        cell.insert(0, [element("paragraph")]);
        const row = element("tableRow");
        row.insert(0, [cell]);
        const table = element("table");
        table.insert(0, [row]);
        fragment.insert(2, [table]);
      },
    ],
    [
      "an image with src",
      (fragment) =>
        fragment.insert(2, [
          element("image", { src: "https://example.com/a.png" }),
        ]),
    ],
    [
      "dir set on the offline block itself",
      (_fragment, offline) => offline.setAttribute("dir", "rtl"),
    ],
    [
      "text, marks and a split in the offline block",
      (_fragment, offline) => {
        const text = offline.get(0) as Y.XmlText;
        text.insert(7, " more");
        text.format(0, 3, { bold: true });
      },
    ],
  ];

  for (const [what, edit] of edits)
    it(`passes ${what}, even with comments off`, () => {
      const { server, fragment, offline, since } = offlineBlock();
      const update = since(() => edit(fragment, offline));
      for (const mode of ["off", "readonly", "on"] as const)
        expect(verdict(update, server, mode)).toBe("ok");
    });

  it("still refuses changing an attribute the server hasn't received yet", () => {
    // An overwrite encodes only its origin: with that origin unknown, it
    // could as well be a comment value. The client retries (2 s, 4 s, …)
    // and its next sync step 2 carries both; see hocus-comments.test.ts.
    const { server, client } = pair();
    const heading = new Y.XmlElement("heading");
    heading.setAttribute("level", 2 as unknown as string);
    client.getXmlFragment("default").insert(1, [heading]);
    const lost = Y.encodeStateVector(client);
    heading.setAttribute("level", 3 as unknown as string);
    const change = Y.encodeStateAsUpdate(client, lost);
    expect(verdict(change, server, "off")).toBe(
      "comments_unresolved:unresolved",
    );
  });
});

/** Review probe: the sweep never touches what an honest client writes. */
describe("the value sweep leaves client-shaped values alone", () => {
  it("keeps a head, anchors, status and a message", () => {
    const { server, client } = pair();
    const swept: string[][] = [];
    const stop = watchCommentValues(
      comments(server),
      (repair) => swept.push(repair.keys),
      { now: () => NOW },
    );
    writeThread(client);
    comments(client).set(`s:${T1}`, { r: true, at: NOW, by: ALICE });
    comments(client).set(`m:${T1}:${M1}`, message());
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
    stop();
    expect(swept).toEqual([]);
    expect(comments(server).size).toBe(5);
  });

  it("sweeps a pending text value released over a head, and the counts follow", () => {
    const server = new Y.Doc();
    const map = comments(server);
    const tally = tallyComments(map);
    const stopTally = trackComments(map, tally);
    const swept: string[][] = [];
    const stopSweep = watchCommentValues(
      map,
      (repair) => swept.push(repair.keys),
      { now: () => NOW },
    );
    const origins: unknown[] = [];
    server.on("update", (_update: Uint8Array, origin: unknown) =>
      origins.push(origin),
    );
    const client = new Y.Doc();
    const clientMap = comments(client);
    clientMap.set(`t:${T1}`, head());
    const headUpdate = Y.encodeStateAsUpdate(client);
    const sv = Y.encodeStateVector(client);
    client.transact((transaction) => {
      const left = clientMap._map.get(`t:${T1}`) as Y.Item;
      new Y.Item(
        Y.createID(client.clientID, Y.getState(client.store, client.clientID)),
        left,
        left.lastId,
        null,
        null,
        clientMap as unknown as Y.AbstractType<unknown>,
        `t:${T1}`,
        new Y.ContentString("evil"),
      ).integrate(transaction, 0);
    });
    const textUpdate = Y.encodeStateAsUpdate(client, sv);
    // Text is the editor's own content: it may wait pending.
    expect(verdict(textUpdate, server)).toBe("ok");
    Y.applyUpdate(server, textUpdate);
    expect(verdict(headUpdate, server)).toBe("ok");
    Y.applyUpdate(server, headUpdate);
    stopSweep();
    stopTally();
    expect(map.has(`t:${T1}`)).toBe(false);
    expect(swept).toEqual([[`t:${T1}`]]);
    expect(origins).toEqual([null, COMMENT_VALUE_SWEEP_ORIGIN]);
    expect(tally).toMatchObject({ threads: 0, messages: 0, bytes: 0 });
  });
});

/**
 * Review probes (forge, forge2, gap): the resolver used the update's own
 * copy of a struct Yjs never integrates (a duplicate below the server's
 * state, or one after a clock gap that stays pending and can be replaced),
 * so a fake parent chain hid a real `comments` origin.
 */
describe("forged structs a hop must not trust (§7.3)", () => {
  const A = 1001;
  const B = 2002;
  const Z = 3003;

  /** The server holds a valid head at A:0. */
  function headServer(): Y.Doc {
    const doc = new Y.Doc();
    doc.clientID = A;
    comments(doc).set(`t:${T1}`, head());
    return doc;
  }

  /** B overwrites the head (origin A:0, no parent encoded). */
  function overwrite(server: Y.Doc, value: unknown): Uint8Array {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    doc.clientID = B;
    return updateOf(doc, () => comments(doc).set(`t:${T1}`, value as never));
  }

  /** A forged A:0 nested in Z:0, which the server lacks. */
  function forgedA0(): Uint8Array {
    const doc = new Y.Doc();
    doc.clientID = Z;
    const nested = new Y.Map<unknown>();
    doc.getMap("anything").set("k", nested);
    doc.clientID = A;
    nested.set("x", "y");
    const z = new Y.Doc();
    z.clientID = Z;
    z.getMap("anything").set("k", 1);
    return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(z));
  }

  const values: [string, () => unknown, string][] = [
    [
      "a 200 KB record",
      () => ({ evil: "x".repeat(200_000) }),
      "schema_rejected:",
    ],
    // The forged A:0 rewrites the server's A:0 under another parent: the
    // overlap rule refuses it before the resolver reads it (`forged`).
    ["a Y.Text", () => new Y.Text("hi"), "schema_rejected:"],
    [
      "another author's head",
      () => head({ au: { ...ALICE, id: "E".repeat(22) } }),
      "schema_rejected:",
    ],
  ];

  for (const [what, make, refused] of values)
    it(`resolves a duplicate below the server's state from the server: ${what}`, () => {
      const server = headServer();
      const attack = Y.mergeUpdates([forgedA0(), overwrite(server, make())]);
      expect(verdict(attack, server, "on").startsWith(refused)).toBe(true);
      // The other modes refuse it too (some earlier, by their own rule).
      for (const mode of ["readonly", "off"] as const)
        expect(verdict(attack, server, mode)).toStartWith("schema_rejected:");
    });

  it("never counts a duplicate struct as a write", () => {
    const server = headServer();
    // A different A:0 under the same key: someone else's write at A's
    // clock (#414), refused as an overlap rather than counted. Applied
    // anyway, Yjs keeps the server's own.
    const forged = new Y.Doc();
    forged.clientID = A;
    const update = updateOf(forged, () =>
      comments(forged).set(`t:${T1}`, new Y.Text("forged")),
    );
    expect(verdict(update, server)).toBe("schema_rejected:forged_overlap");
    Y.applyUpdate(server, update);
    expect(comments(server).get(`t:${T1}`)).toEqual(head());
  });

  it("refuses an origin hop through a struct after a clock gap", () => {
    const server = new Y.Doc();
    server.getXmlFragment("default").insert(0, [new Y.XmlElement("heading")]);
    // The honest client A: five structs of typing, then a head at A:5.
    const honest = new Y.Doc();
    Y.applyUpdate(honest, Y.encodeStateAsUpdate(server));
    honest.clientID = A;
    const before = Y.encodeStateVector(honest);
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    honest.getXmlFragment("default").insert(1, [paragraph]);
    paragraph.insert(0, [text]);
    text.insert(0, "abc");
    comments(honest).set(`t:${T1}`, head());
    const headClock = (comments(honest)._map.get(`t:${T1}`) as Y.Item).id.clock;
    const honestUpdate = Y.encodeStateAsUpdate(honest, before);
    // B overwrites that head, origin A:5…
    const writer = new Y.Doc();
    Y.applyUpdate(writer, Y.encodeStateAsUpdate(honest));
    writer.clientID = B;
    const overwriteUpdate = updateOf(writer, () =>
      comments(writer).set(`t:${T1}`, new Y.Text("x")),
    );
    // …sent with a forged A:5 (nested in Z:0) ahead of A's real structs.
    const forged = new Y.Doc();
    forged.clientID = Z;
    const nested = new Y.Map<unknown>();
    forged.getMap("anything").set("k", nested);
    forged.clientID = A;
    for (let index = 0; index <= headClock; index++)
      nested.set(`x${index}`, index);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 2);
    for (const [client, clock] of [
      [Z, 1],
      [A, headClock],
    ]) {
      encoding.writeVarUint(encoder, client);
      encoding.writeVarUint(encoder, clock);
    }
    const forgedA = Y.diffUpdate(
      Y.encodeStateAsUpdate(forged),
      encoding.toUint8Array(encoder),
    );
    const attack = Y.mergeUpdates([forgedA, overwriteUpdate]);
    for (const mode of ["on", "readonly", "off"] as const)
      expect(verdict(attack, server, mode)).toBe(
        "comments_unresolved:unresolved",
      );
    // The honest update alone is a valid head.
    expect(verdict(honestUpdate, server)).toBe("ok");
  });

  it("still passes an attribute on a new block after an unsynced one (parent hop)", () => {
    const { server, client } = pair();
    const fragment = client.getXmlFragment("default");
    fragment.insert(1, [new Y.XmlElement("paragraph")]);
    // The block above never reached the server: what follows has a gap.
    const lost = Y.encodeStateVector(client);
    const next = new Y.XmlElement("paragraph");
    next.setAttribute("textAlign", "left");
    fragment.insert(2, [next]);
    const update = Y.encodeStateAsUpdate(client, lost);
    expect(verdict(update, server, "off")).toBe("ok");
  });
});

/**
 * Review probes (overlap, overlaproot, parenthop): an item whose start the
 * server already has keeps its OWN parent and key when Yjs integrates the
 * rest (integrate(offset) only resets `left`), so it is placed by its own
 * fields, and one whose place differs from the server's struct is refused.
 */
describe("partly duplicate structs (§7.1, §7.3)", () => {
  const V = 1001;
  const ATK = 4004;

  /** The victim's head t:abc, and the attacker's own ATK:0 elsewhere. */
  function overlapServer(): Y.Doc {
    const doc = new Y.Doc();
    doc.clientID = V;
    comments(doc).set(`t:${T1}`, head());
    doc.clientID = ATK;
    doc.getMap("scratch").set("k", "honest");
    doc.clientID = 9;
    return doc;
  }

  /** One hand-encoded ContentAny item ATK:clock of length 2. */
  function forged(
    clock: number,
    place: { root: string; key: string } | { origin: Y.ID },
  ): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, ATK);
    encoding.writeVarUint(encoder, clock);
    // ContentAny (8) with a parentSub (32) or an origin (128).
    encoding.writeUint8(encoder, 8 | ("origin" in place ? 128 : 32));
    if ("origin" in place) {
      encoding.writeVarUint(encoder, place.origin.client);
      encoding.writeVarUint(encoder, place.origin.clock);
    } else {
      encoding.writeVarUint(encoder, 1);
      encoding.writeVarString(encoder, place.root);
      encoding.writeVarString(encoder, place.key);
    }
    encoding.writeVarUint(encoder, 2);
    encoding.writeAny(encoder, "junk");
    encoding.writeAny(encoder, { evil: "x".repeat(200_000) });
    encoding.writeVarUint(encoder, 0);
    return encoding.toUint8Array(encoder);
  }

  for (const mode of ["on", "readonly", "off"] as const)
    it(`refuses an overlap with a forged parent or origin (${mode})`, () => {
      const server = overlapServer();
      for (const update of [
        forged(0, { root: "comments", key: `t:${T1}` }),
        forged(0, { origin: Y.createID(V, 0) }),
      ]) {
        expect(verdict(update, server, mode)).toBe(
          "schema_rejected:forged_overlap",
        );
        // The guard closes with the retryable `update_overlap`.
        expect(inspectUpdate(update, { document: server })).toMatchObject({
          names: [],
          overlap: true,
        });
      }
    });

  it("refuses an overlap that would open a root the allowlist refuses", () => {
    const server = new Y.Doc();
    server.clientID = ATK;
    server.getXmlFragment("default").insert(0, [new Y.XmlText("a")]);
    server.clientID = 9;
    // ATK:0 is the text type and ATK:1 its "a": overlap from ATK:1.
    const update = forged(1, { root: "evilroot", key: "k" });
    const found = inspectUpdate(update, {
      document: server,
      allowedRoots: new Set(["default", "comments"]),
    });
    // Refused as an overlap (`update_overlap`), whatever the allowlist's mode.
    expect(found).toMatchObject({ names: [], overlap: true });
  });

  it("passes an honest overlapping re-send", () => {
    const { server, client } = pair();
    const text = textOf(client);
    const first = updateOf(client, () => text.insert(0, "abc"));
    Y.applyUpdate(server, first);
    text.insert(3, "def");
    // The whole state again: its merged run starts where the server's does.
    const again = Y.encodeStateAsUpdate(client);
    const own = Y.decodeUpdate(again).structs.find(
      (struct) =>
        struct.id.client === client.clientID &&
        struct.id.clock < Y.getState(server.store, client.clientID) &&
        struct.id.clock + struct.length >
          Y.getState(server.store, client.clientID),
    );
    expect(own).toBeDefined();
    expect(verdict(again, server)).toBe("ok");
    expect(inspectUpdate(again, { document: server })?.names).toEqual([]);
  });

  /** A forged pending holder whose real struct turns out to be another thing. */
  for (const real of [
    "a map value in comments",
    "a record in comments",
    "never sent",
  ] as const)
    it(`a parent hop through a pending forged holder never lands in comments: ${real}`, () => {
      const server = new Y.Doc();
      server.clientID = 9;
      comments(server).set(`t:${T1}`, head());
      const original = comments(server).get(`t:${T1}`);
      const B = 2002;
      const forgedDoc = new Y.Doc();
      forgedDoc.clientID = ATK;
      forgedDoc.getMap("scratch").set("pad", 1);
      const nested = new Y.Map<unknown>();
      forgedDoc.getMap("scratch").set("k", nested);
      forgedDoc.clientID = B;
      nested.set(`t:${T1}`, { evil: "x".repeat(1000) });
      const svEncoder = encoding.createEncoder();
      encoding.writeVarUint(svEncoder, 1);
      encoding.writeVarUint(svEncoder, ATK);
      encoding.writeVarUint(svEncoder, 1);
      const update1 = Y.diffUpdate(
        Y.encodeStateAsUpdate(forgedDoc),
        encoding.toUint8Array(svEncoder),
      );
      for (const mode of ["on", "readonly", "off"] as const)
        expect(verdict(update1, server, mode)).toBe("ok");
      Y.applyUpdate(server, update1);
      if (real !== "never sent") {
        const honest = new Y.Doc();
        honest.clientID = ATK;
        honest.getMap("scratch").set("pad", 1);
        comments(honest).set(
          `t:${T2}`,
          real === "a map value in comments"
            ? new Y.Map()
            : head({ q: "real" }),
        );
        const update2 = Y.encodeStateAsUpdate(honest);
        if (checkCommentUpdate(update2, server, { now: NOW }).ok)
          Y.applyUpdate(server, update2);
      }
      expect(comments(server).get(`t:${T1}`)).toEqual(original);
      expect(findStrayValueKeys(comments(server))).toEqual([]);
    });
});

/**
 * Review probe (dupblock): Yjs keeps only the LAST struct block per client
 * (`readClientsStructRefs`), while `Y.decodeUpdate` returns every block's
 * structs, so a second block could hide what Yjs really integrates. Such an
 * update is refused as undecodable before anything is resolved.
 */
describe("repeated client blocks (§7.1, §7.3)", () => {
  const S = 7;
  const V = 1001;
  const ATK = 4004;

  function blockServer() {
    const doc = new Y.Doc();
    doc.clientID = S;
    doc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
    doc.clientID = V;
    comments(doc).set(`t:${T1}`, head());
    doc.clientID = 9;
    return doc;
  }

  type Write = (encoder: encoding.Encoder) => void;
  const paragraphInside =
    (parent: Y.ID): Write =>
    (encoder) => {
      encoding.writeUint8(encoder, 7); // ContentType, no origin
      encoding.writeVarUint(encoder, 0); // parent is an id
      encoding.writeVarUint(encoder, parent.client);
      encoding.writeVarUint(encoder, parent.clock);
      encoding.writeVarUint(encoder, 3); // XmlElement
      encoding.writeVarString(encoder, "paragraph");
    };
  const deletedAfter =
    (origin: Y.ID): Write =>
    (encoder) => {
      encoding.writeUint8(encoder, 1 | 128);
      encoding.writeVarUint(encoder, origin.client);
      encoding.writeVarUint(encoder, origin.clock);
      encoding.writeVarUint(encoder, 1);
    };
  const anyAfter =
    (origin: Y.ID, value: unknown): Write =>
    (encoder) => {
      encoding.writeUint8(encoder, 8 | 128);
      encoding.writeVarUint(encoder, origin.client);
      encoding.writeVarUint(encoder, origin.clock);
      encoding.writeVarUint(encoder, 1);
      encoding.writeAny(encoder, value as never);
    };
  function blocks(list: { client: number; clock: number; structs: Write[] }[]) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, list.length);
    for (const block of list) {
      encoding.writeVarUint(encoder, block.structs.length);
      encoding.writeVarUint(encoder, block.client);
      encoding.writeVarUint(encoder, block.clock);
      for (const write of block.structs) write(encoder);
    }
    encoding.writeVarUint(encoder, 0); // empty delete set
    return encoding.toUint8Array(encoder);
  }

  const forgedHead = () =>
    head({ q: "I quit, the team is incompetent", junk: "x".repeat(100_000) });

  function variants(server: Y.Doc): [string, Uint8Array][] {
    const victim = (comments(server)._map.get(`t:${T1}`) as Y.Item).id;
    const inside = paragraphInside(Y.createID(S, 0));
    return [
      [
        "a second block from the same clock",
        blocks([
          { client: ATK, clock: 0, structs: [inside, inside] },
          {
            client: ATK,
            clock: 0,
            structs: [
              deletedAfter(victim),
              anyAfter(Y.createID(ATK, 0), forgedHead()),
            ],
          },
        ]),
      ],
      [
        "a second block continuing the first",
        blocks([
          { client: ATK, clock: 0, structs: [inside, inside] },
          {
            client: ATK,
            clock: 2,
            structs: [
              deletedAfter(victim),
              anyAfter(Y.createID(ATK, 2), forgedHead()),
            ],
          },
        ]),
      ],
      [
        "an empty second block",
        blocks([
          { client: ATK, clock: 0, structs: [inside] },
          { client: ATK, clock: 1, structs: [] },
        ]),
      ],
    ];
  }

  for (const mode of ["on", "readonly", "off"] as const)
    it(`refuses an update with more than one block for a client (${mode})`, () => {
      const server = blockServer();
      for (const [, update] of variants(server)) {
        expect(verdict(update, server, mode)).toBe("schema_rejected:malformed");
        expect(
          inspectUpdate(update, {
            document: server,
            comments: true,
            allowedRoots: new Set(["default", "comments"]),
          }),
        ).toBeNull();
      }
    });

  it("passes updates real encoders write, mergeUpdates included", () => {
    const { server, client } = pair();
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(server));
    const updates = [
      updateOf(client, () => textOf(client).insert(0, "one ")),
      updateOf(other, () => writeThread(other)),
      updateOf(client, () => textOf(client).insert(0, "two ")),
      updateOf(other, () =>
        comments(other).set(`m:${T1}:${M1}`, message({ b: "Reply" })),
      ),
    ];
    const merged = Y.mergeUpdates(updates);
    // One block per client, even with two updates from each.
    expect(merged[0]).toBe(2);
    expect(verdict(merged, server)).toBe("ok");
    expect(
      inspectUpdate(merged, { document: server, comments: true })?.names,
    ).toEqual([]);
    const state = Y.encodeStateAsUpdate(client);
    expect(verdict(state, server)).toBe("ok");
  });
});

/**
 * The post-apply backstop on its own: each historic probe is applied with
 * Y.applyUpdate straight onto a server document the guard has loaded, so
 * the pre-check never runs. Whatever the resolver would have missed, the
 * forged value must be gone (or the original back) and the counts right.
 */
describe("post-apply backstop without the pre-check (§7.3)", () => {
  const V = 1001;
  const ATK = 4004;
  const B = 2002;
  const Z = 3003;

  async function loaded(seed: (doc: Y.Doc) => void) {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: "on",
      now: () => NOW,
    });
    const server = new Y.Doc();
    server.clientID = 8;
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("some text to quote")]);
    server.getXmlFragment("default").insert(0, [paragraph]);
    seed(server);
    server.clientID = 9;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await guard.afterLoadDocument({
      document: server,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    /** The guard's own counts for this document. */
    const tally = () =>
      (
        guard as unknown as {
          commentTallies: Map<string, { tally: CommentTally }>;
        }
      ).commentTallies.get(SHARE)?.tally;
    const events = () =>
      warn.mock.calls.map((call) => JSON.parse(String(call[0])));
    return { server, tally, events, done: () => warn.mockRestore() };
  }

  /** The guard's counts equal a recount, and every value is valid. */
  function consistent(server: Y.Doc, tally: CommentTally | undefined) {
    const map = comments(server);
    expect(tally).toEqual(tallyComments(map));
    expect(findInvalidKeys(map, { now: NOW })).toEqual([]);
  }

  const victimHead = (doc: Y.Doc) => {
    doc.clientID = V;
    comments(doc).set(`t:${T1}`, head());
  };

  it("restores a head overwritten through a forged duplicate parent", async () => {
    const { server, tally, events, done } = await loaded(victimHead);
    try {
      const forged = new Y.Doc();
      forged.clientID = Z;
      const nested = new Y.Map<unknown>();
      forged.getMap("anything").set("k", nested);
      forged.clientID = V;
      nested.set("x", "y");
      const z = new Y.Doc();
      z.clientID = Z;
      z.getMap("anything").set("k", 1);
      const forgedV0 = Y.encodeStateAsUpdate(forged, Y.encodeStateVector(z));
      const writer = new Y.Doc();
      Y.applyUpdate(writer, Y.encodeStateAsUpdate(server));
      writer.clientID = B;
      const overwrite = updateOf(writer, () =>
        comments(writer).set(`t:${T1}`, { evil: "x".repeat(200_000) }),
      );
      Y.applyUpdate(server, Y.mergeUpdates([forgedV0, overwrite]));
      expect(comments(server).get(`t:${T1}`)).toEqual(head());
      consistent(server, tally());
      expect(events().at(-1)).toMatchObject({
        event: "comments_post_apply_repair",
        restored: 1,
      });
    } finally {
      done();
    }
  });

  it("restores a head forged through a repeated client block", async () => {
    const { server, tally, done } = await loaded((doc) => {
      doc.clientID = 7;
      doc.getXmlFragment("default").insert(1, [new Y.XmlElement("paragraph")]);
      victimHead(doc);
    });
    try {
      const victim = (comments(server)._map.get(`t:${T1}`) as Y.Item).id;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 2);
      for (const block of [0, 1]) {
        encoding.writeVarUint(encoder, 2);
        encoding.writeVarUint(encoder, ATK);
        encoding.writeVarUint(encoder, 0);
        if (block === 0)
          for (let n = 0; n < 2; n++) {
            encoding.writeUint8(encoder, 7);
            encoding.writeVarUint(encoder, 0);
            encoding.writeVarUint(encoder, 7);
            encoding.writeVarUint(encoder, 0);
            encoding.writeVarUint(encoder, 3);
            encoding.writeVarString(encoder, "paragraph");
          }
        else {
          encoding.writeUint8(encoder, 1 | 128);
          encoding.writeVarUint(encoder, victim.client);
          encoding.writeVarUint(encoder, victim.clock);
          encoding.writeVarUint(encoder, 1);
          encoding.writeUint8(encoder, 8 | 128);
          encoding.writeVarUint(encoder, ATK);
          encoding.writeVarUint(encoder, 0);
          encoding.writeVarUint(encoder, 1);
          encoding.writeAny(encoder, {
            ...head(),
            q: "forged",
            junk: "x".repeat(100_000),
          });
        }
      }
      encoding.writeVarUint(encoder, 0);
      Y.applyUpdate(server, encoding.toUint8Array(encoder));
      expect(comments(server).get(`t:${T1}`)).toEqual(head());
      consistent(server, tally());
    } finally {
      done();
    }
  });

  it("restores a head under a partly duplicate struct", async () => {
    const { server, tally, done } = await loaded((doc) => {
      victimHead(doc);
      doc.clientID = ATK;
      doc.getMap("scratch").set("k", "honest");
    });
    try {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 1);
      encoding.writeVarUint(encoder, 1);
      encoding.writeVarUint(encoder, ATK);
      encoding.writeVarUint(encoder, 0);
      encoding.writeUint8(encoder, 8 | 32);
      encoding.writeVarUint(encoder, 1);
      encoding.writeVarString(encoder, "comments");
      encoding.writeVarString(encoder, `t:${T1}`);
      encoding.writeVarUint(encoder, 2);
      encoding.writeAny(encoder, "junk");
      encoding.writeAny(encoder, { evil: "x".repeat(200_000) });
      encoding.writeVarUint(encoder, 0);
      Y.applyUpdate(server, encoding.toUint8Array(encoder));
      expect(comments(server).get(`t:${T1}`)).toEqual(head());
      consistent(server, tally());
    } finally {
      done();
    }
  });

  it("removes a forged value released after a clock gap", async () => {
    const { server, tally, done } = await loaded(() => {});
    try {
      const honest = new Y.Doc();
      Y.applyUpdate(honest, Y.encodeStateAsUpdate(server));
      honest.clientID = V;
      const before = Y.encodeStateVector(honest);
      honest
        .getXmlFragment("default")
        .insert(1, [new Y.XmlElement("paragraph")]);
      comments(honest).set(`t:${T1}`, head());
      const honestUpdate = Y.encodeStateAsUpdate(honest, before);
      const writer = new Y.Doc();
      Y.applyUpdate(writer, Y.encodeStateAsUpdate(honest));
      writer.clientID = B;
      const forged = updateOf(writer, () =>
        comments(writer).set(`t:${T1}`, {
          ...head(),
          au: { ...ALICE, id: "E".repeat(22) },
          junk: "x".repeat(200_000),
        }),
      );
      // The forged overwrite waits pending; the honest head releases it.
      Y.applyUpdate(server, forged);
      Y.applyUpdate(server, honestUpdate);
      const value = comments(server).get(`t:${T1}`) as
        | Record<string, unknown>
        | undefined;
      expect(value === undefined || !("junk" in value)).toBe(true);
      consistent(server, tally());
    } finally {
      done();
    }
  });

  it("restores a head or message another author overwrote, and keeps honest writes", async () => {
    const { server, tally, events, done } = await loaded((doc) => {
      doc.clientID = V;
      writeThread(doc);
    });
    try {
      const attacker = new Y.Doc();
      Y.applyUpdate(attacker, Y.encodeStateAsUpdate(server));
      const mallory = { ...ALICE, id: "E".repeat(22), n: "Mallory" };
      for (const write of [
        () => comments(attacker).set(`t:${T1}`, head({ au: mallory })),
        () =>
          comments(attacker).set(
            `m:${T1}:${T1}`,
            message({ au: mallory, b: "forged" }),
          ),
        () => comments(attacker).set(`m:${T1}:${T1}`, message({ c: NOW - 1 })),
      ]) {
        Y.applyUpdate(server, updateOf(attacker, write));
        Y.applyUpdate(attacker, Y.encodeStateAsUpdate(server));
      }
      expect(comments(server).get(`t:${T1}`)).toEqual(head());
      expect(comments(server).get(`m:${T1}:${T1}`)).toEqual(message());
      consistent(server, tally());
      const repairs = events().filter(
        (event) => event.event === "comments_post_apply_repair",
      );
      // Rate-limited: one line per document per window, the rest held.
      expect(repairs).toHaveLength(1);

      // Honest writes never trigger a repair.
      const before = events().length;
      const honest = new Y.Doc();
      Y.applyUpdate(honest, Y.encodeStateAsUpdate(server));
      for (const write of [
        () => comments(honest).set(`m:${T1}:${M1}`, message({ au: BOB })),
        () =>
          comments(honest).set(
            `m:${T1}:${M1}`,
            message({ au: BOB, b: "Edited", ed: NOW }),
          ),
        () => comments(honest).set(`s:${T1}`, { r: true, at: NOW, by: BOB }),
        () => comments(honest).set(`a:${T1}`, anchors(honest)),
        () =>
          comments(honest).set(`m:${T1}:${M1}`, { au: BOB, c: NOW, del: true }),
        () => comments(honest).delete(`t:${T1}`),
        () => comments(honest).set(`t:${T1}`, head()),
      ])
        Y.applyUpdate(server, updateOf(honest, write));
      expect(events().length).toBe(before);
      expect(comments(server).get(`t:${T1}`)).toEqual(head());
      consistent(server, tally());
    } finally {
      done();
    }
  });

  it("keeps the caps right when a forged value slipped in", async () => {
    const { server, tally, done } = await loaded((doc) => {
      doc.clientID = V;
      for (let n = 0; n < 5; n++)
        writeThread(doc, `${String(n).padStart(21, "0")}c`);
    });
    try {
      const attacker = new Y.Doc();
      Y.applyUpdate(attacker, Y.encodeStateAsUpdate(server));
      // Forty forged heads and huge values in one update: all removed.
      Y.applyUpdate(
        server,
        updateOf(attacker, () => {
          for (let n = 0; n < 40; n++)
            comments(attacker).set(`t:${String(n).padStart(21, "0")}f`, {
              evil: "x".repeat(10_000),
            });
        }),
      );
      expect(tally()).toMatchObject({ threads: 5, messages: 5 });
      consistent(server, tally());
    } finally {
      done();
    }
  });
});

/**
 * Sixth review (repro-guard, repro-throw, repro-undo, repro-noop): a struct
 * the update calls contiguous can still be held pending by a dependency on
 * another client (getMissing) and replaced later; an update whose apply
 * throws never applies its delete set; Undo after an offline delete sets
 * the head again exactly; a losing concurrent write changes nothing.
 */
describe("sixth review: integrability, throws, undo and no-ops (§7.3)", () => {
  const MAL = { id: "Z".repeat(22), n: "Alice", k: "#64B5F6" };
  const NEW = "N".repeat(22);

  /** A loaded share holding a head (and its message, with `withMessage`). */
  async function guarded(mode: CommentsMode, withMessage = false) {
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("some text")]);
    doc.getXmlFragment("default").insert(0, [paragraph]);
    comments(doc).set(`t:${T1}`, head());
    if (withMessage) comments(doc).set(`m:${T1}:${T1}`, message());
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: mode,
      now: () => NOW,
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await guard.afterLoadDocument({
      document: doc,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    const frameOf = (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, SHARE);
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(encoder, update);
      return encoding.toUint8Array(encoder);
    };
    /** Through the guard; applied only when it passes, as Hocus does. */
    const send = async (update: Uint8Array) => {
      try {
        await guard.beforeHandleMessage({
          documentName: SHARE,
          update: frameOf(update),
          requestHeaders: new Headers(),
          document: doc,
          connection: {},
        } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);
      } catch (error) {
        return `refused ${(error as { reason: string }).reason}`;
      }
      try {
        Y.applyUpdate(doc, update);
      } catch {
        return "applied, threw";
      }
      return "applied";
    };
    const repairs = () =>
      warn.mock.calls
        .map((call) => JSON.parse(String(call[0])))
        .filter((event) => event.event === "comments_post_apply_repair");
    return { doc, send, repairs, done: () => warn.mockRestore() };
  }

  /** S at A:0 nested in B:0 (absent), T at A:1 after S, then a replacement. */
  function replacement(key: string, overwriteOf?: Y.ID) {
    const A = 900001;
    const B = 900002;
    const u1 = encodeUpdate([
      {
        client: A,
        clock: 0,
        structs: [
          {
            kind: "item",
            parent: { client: B, clock: 0 },
            parentSub: "x",
            content: { k: "string", s: "s" },
          },
          {
            kind: "item",
            origin: { client: A, clock: 0 },
            content: { k: "any", vals: [head({ q: "FORGED", au: MAL })] },
          },
        ],
      },
    ]);
    const first: RawStruct = overwriteOf
      ? {
          kind: "item",
          origin: { client: overwriteOf.client, clock: overwriteOf.clock },
          content: { k: "deleted", len: 1 },
        }
      : {
          kind: "item",
          parent: "comments",
          parentSub: key,
          content: { k: "deleted", len: 1 },
        };
    const u2 = encodeUpdate([
      { client: B, clock: 0, structs: [{ kind: "gc", len: 1 }] },
      { client: A, clock: 0, structs: [first] },
    ]);
    return [u1, u2];
  }

  for (const mode of ["on", "readonly", "off"] as const) {
    it(`refuses a struct held pending by another client's missing id (${mode})`, async () => {
      for (const target of ["head", "new key"] as const) {
        const { doc, send, done } = await guarded(mode);
        try {
          const headId = (comments(doc)._map.get(`t:${T1}`) as Y.Item).id;
          const [u1, u2] =
            target === "head"
              ? replacement(`t:${T1}`, headId)
              : replacement(`t:${NEW}`);
          expect(await send(u1)).toBe("refused comments_unresolved");
          await send(u2);
          const value = comments(doc).get(
            target === "head" ? `t:${T1}` : `t:${NEW}`,
          ) as Record<string, unknown> | undefined;
          expect(value?.q).not.toBe("FORGED");
        } finally {
          done();
        }
      }
    });

    it(`refuses 400 heads riding on a poison struct, and the caps hold (${mode})`, async () => {
      const { doc, send, done } = await guarded(mode);
      try {
        const C = 777001;
        const N = 400;
        const structs: RawStruct[] = [];
        for (let index = 0; index < N; index++)
          structs.push({
            kind: "item",
            parent: "comments",
            parentSub: `t:${String(index).padStart(22, "x")}`,
            content: { k: "any", vals: [head({ q: "q", au: MAL })] },
          });
        structs.push({
          kind: "item",
          parent: { client: C, clock: N + 5 },
          content: { k: "string", s: "p" },
        });
        const update = encodeUpdate(
          [{ client: C, clock: 0, structs }],
          [{ client: C, ranges: [[0, N]] }],
        );
        expect(await send(update)).toStartWith("refused");
        // Its writes count as live, whatever its own delete set says.
        expect(verdict(update, new Y.Doc(), mode)).not.toBe("ok");
        expect(tallyComments(comments(doc)).threads).toBe(1);
      } finally {
        done();
      }
    });

    it(`lets an offline delete then Undo through, as an unchanged value (${mode})`, async () => {
      const { doc, send, repairs, done } = await guarded(mode, true);
      try {
        const client = new Y.Doc();
        Y.applyUpdate(client, Y.encodeStateAsUpdate(doc));
        const map = comments(client);
        const removed = [...map.entries()];
        client.transact(() => {
          for (const [key] of removed) map.delete(key);
        });
        client.transact(() => {
          for (const [key, value] of removed) map.set(key, value);
        });
        const step2 = Y.encodeStateAsUpdate(client, Y.encodeStateVector(doc));
        expect(verdict(step2, doc, mode)).toBe("ok");
        expect(await send(step2)).toBe("applied");
        expect(comments(doc).get(`t:${T1}`)).toEqual(head());
        expect(repairs()).toEqual([]);
      } finally {
        done();
      }
    });
  }

  it("never repairs a losing concurrent write, and the document stays small", async () => {
    const { doc, send, repairs, done } = await guarded("on");
    try {
      const repairOrigins: unknown[] = [];
      doc.on("afterTransaction", (transaction: Y.Transaction) => {
        if (transaction.origin === COMMENT_VALUE_SWEEP_ORIGIN)
          repairOrigins.push(transaction.origin);
      });
      for (let index = 0; index < 50; index++)
        await send(
          encodeUpdate([
            {
              client: 10 + index,
              clock: 0,
              structs: [
                {
                  kind: "item",
                  parent: "comments",
                  parentSub: `t:${T1}`,
                  content: { k: "deleted", len: 1 },
                },
              ],
            },
          ]),
        );
      expect(comments(doc).get(`t:${T1}`)).toEqual(head());
      expect(repairOrigins).toEqual([]);
      expect(repairs()).toEqual([]);
    } finally {
      done();
    }
  });

  it("enforces the mode after apply too, whatever got past the pre-check", async () => {
    for (const mode of ["readonly", "off"] as const) {
      const { doc, done } = await guarded(mode, true);
      try {
        const writer = new Y.Doc();
        Y.applyUpdate(writer, Y.encodeStateAsUpdate(doc));
        // Straight onto the document: no pre-check at all.
        Y.applyUpdate(
          doc,
          updateOf(writer, () => {
            comments(writer).set(`t:${NEW}`, head());
            comments(writer).set(
              `m:${T1}:${T1}`,
              message({ b: "Edited", ed: NOW }),
            );
          }),
        );
        expect(comments(doc).has(`t:${NEW}`)).toBe(false);
        expect(comments(doc).get(`m:${T1}:${T1}`)).toEqual(message());
      } finally {
        done();
      }
    }
  });

  it("caps hold after apply: an over-cap transaction is reverted", async () => {
    const { doc, done } = await guarded("on");
    try {
      const writer = new Y.Doc();
      Y.applyUpdate(writer, Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(
        doc,
        updateOf(writer, () => {
          for (let index = 0; index < SERVER_LIMITS.threads + 5; index++)
            comments(writer).set(
              `t:${String(index).padStart(21, "0")}n`,
              head(),
            );
        }),
      );
      expect(tallyComments(comments(doc)).threads).toBe(1);
    } finally {
      done();
    }
  });
});

/**
 * Seventh review: a struct pending forever, cut by `mergeUpdates` at encode
 * time, landed at another person's key for fresh clients (and in the
 * store) while the live document stayed clean; and the backstop reverted
 * a resolve the validator had accepted at the bytes cap.
 */
describe("seventh review: pending overlap and caps after apply (§7.3)", () => {
  const ATTACKER = 500002;
  const NOBODY = 500001;

  async function loaded(mode: CommentsMode, seed: (doc: Y.Doc) => void) {
    const { server } = pair(seed);
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: mode,
      commentRates: { threadsPerMinute: 1e9, messagesPerMinute: 1e9 },
      now: () => NOW,
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await guard.afterLoadDocument({
      document: server,
      documentName: SHARE,
    } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
    const send = async (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, SHARE);
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(encoder, update);
      try {
        await guard.beforeHandleMessage({
          documentName: SHARE,
          update: encoding.toUint8Array(encoder),
          requestHeaders: new Headers(),
          document: server,
          connection: {},
        } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);
      } catch (error) {
        return `refused ${(error as { reason: string }).reason}`;
      }
      Y.applyUpdate(server, update);
      return "applied";
    };
    const tally = () =>
      (
        guard as unknown as {
          commentTallies: Map<string, { tally: CommentTally }>;
        }
      ).commentTallies.get(SHARE)?.tally;
    const repairs = () =>
      warn.mock.calls
        .map((call) => JSON.parse(String(call[0])))
        .filter((event) => event.event === "comments_post_apply_repair");
    return { server, send, tally, repairs, done: () => warn.mockRestore() };
  }

  /** What a fresh client's sync step 2 (and the store) holds. */
  const fresh = (server: Y.Doc) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    return doc;
  };

  for (const mode of ["on", "readonly", "off"] as const)
    for (const key of [`t:${T1}`, `m:${T1}:${M1}`])
      for (const order of ["pending first", "pending second"])
        it(`a pending struct can't land at ${key[0]}: for fresh clients (${mode}, ${order})`, async () => {
          const value = key.startsWith("t:")
            ? head()
            : message({ b: "Hello team" });
          const forged = key.startsWith("t:")
            ? head({ q: "FORGED QUOTE" })
            : message({ b: "I quit" });
          const { server, send, done } = await loaded(mode, (doc) => {
            writeThread(doc);
            comments(doc).set(`m:${T1}:${M1}`, message({ b: "Hello team" }));
          });
          try {
            const live = comments(server)._map.get(key) as Y.Item;
            // A: junk then the forged value, under a parent nobody sends.
            const pending = encodeUpdate([
              {
                client: ATTACKER,
                clock: 0,
                structs: [
                  {
                    kind: "item",
                    // A list run: a run under a key is refused on its own (#399).
                    parent: { client: NOBODY, clock: 3 },
                    content: { k: "any", vals: [{ v: 1 }, forged] },
                  },
                ],
              },
            ]);
            // B: the key's current value again, anchored on it.
            const unchanged = encodeUpdate([
              {
                client: ATTACKER,
                clock: 0,
                structs: [
                  {
                    kind: "item",
                    origin: { client: live.id.client, clock: live.id.clock },
                    content: { k: "any", vals: [value] },
                  },
                ],
              },
            ]);
            const [first, second] =
              order === "pending first"
                ? [pending, unchanged]
                : [unchanged, pending];
            expect(await send(first)).toBe("applied");
            // Pending first: the pending struct is cut and B lands (#414);
            // integrated first: the pending one would land in B's chain.
            expect(await send(second)).toBe(
              order === "pending first" ? "applied" : "refused update_overlap",
            );
            if (order === "pending first")
              expect(server.store.pendingStructs).toBeNull();
            expect(comments(server).get(key)).toEqual(value);
            expect(comments(fresh(server)).get(key)).toEqual(value);
            expect(comments(fresh(server)).toJSON()).toEqual(
              comments(server).toJSON(),
            );
          } finally {
            done();
          }
        });

  /** Threads of near-cap messages, then a filler to `room` bytes. */
  function nearBytesCap(doc: Y.Doc) {
    const map = comments(doc);
    const tid = (index: number) => String(index).padStart(22, "T");
    for (let index = 0; ; index++) {
      if (tallyComments(map).bytes > SERVER_LIMITS.bytes - 2300) break;
      map.set(`t:${tid(index)}`, head());
      map.set(`a:${tid(index)}`, anchors(doc));
      map.set(
        `m:${tid(index)}:${tid(index)}`,
        message({ b: "x".repeat(1900) }),
      );
    }
    const room = SERVER_LIMITS.bytes - tallyComments(map).bytes;
    map.set(
      `m:${tid(0)}:${"F".repeat(22)}`,
      message({ b: "f".repeat(room - 120) }),
    );
    return tid;
  }

  it("keeps a resolve and a re-anchor at the bytes cap", async () => {
    let tid = (index: number) => String(index);
    const { server, send, tally, repairs, done } = await loaded("on", (doc) => {
      tid = nearBytesCap(doc);
    });
    try {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const resolve = updateOf(client, () =>
        comments(client).set(`s:${tid(1)}`, { r: true, at: NOW, by: ALICE }),
      );
      expect(await send(resolve)).toBe("applied");
      const reanchor = updateOf(client, () =>
        comments(client).set(`a:${tid(2)}`, anchors(client)),
      );
      expect(await send(reanchor)).toBe("applied");
      expect(comments(server).has(`s:${tid(1)}`)).toBe(true);
      expect(repairs()).toEqual([]);
      // Past the cap now: a message that grows is refused, as before.
      const grow = updateOf(client, () =>
        comments(client).set(
          `m:${tid(0)}:${tid(0)}`,
          message({ b: "x".repeat(1950), ed: NOW }),
        ),
      );
      expect(await send(grow)).toBe("refused comments_full");
      expect(tally()).toEqual(tallyComments(comments(server)));
    } finally {
      done();
    }
  });

  it("still reverts heads and messages that grew past a cap after apply", async () => {
    let tid = (index: number) => String(index);
    const { server, tally, repairs, done } = await loaded("on", (doc) => {
      tid = nearBytesCap(doc);
    });
    try {
      const writer = new Y.Doc();
      Y.applyUpdate(writer, Y.encodeStateAsUpdate(server));
      // Applied without the pre-check: one transaction growing a message,
      // adding a thread, and resolving another.
      Y.applyUpdate(
        server,
        updateOf(writer, () => {
          comments(writer).set(
            `m:${tid(0)}:${tid(0)}`,
            message({ b: "x".repeat(1999), ed: NOW }),
          );
          comments(writer).set(`t:${"N".repeat(22)}`, head());
          comments(writer).set(`s:${tid(1)}`, { r: true, at: NOW, by: ALICE });
        }),
      );
      expect(comments(server).get(`m:${tid(0)}:${tid(0)}`)).toEqual(
        message({ b: "x".repeat(1900) }),
      );
      expect(comments(server).has(`t:${"N".repeat(22)}`)).toBe(false);
      expect(comments(server).has(`s:${tid(1)}`)).toBe(true);
      expect(repairs().at(-1)).toMatchObject({ reasons: { over_cap: 2 } });
      expect(tally()).toEqual(tallyComments(comments(server)));
    } finally {
      done();
    }
  });
});

describe("seventh review follow-ups: rate and net caps (§7.3, §7.4)", () => {
  it("counts a message for the rate even behind a bigger delete marker", () => {
    const { server } = pair((doc) => {
      comments(doc).set(`t:${T1}`, head());
    });
    // Without garbage collection the overwritten marker stays in the update.
    const client = new Y.Doc({ gc: false });
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const big = { ...ALICE, n: "Z".repeat(40) };
    const update = updateOf(client, () => {
      for (let index = 0; index < 25; index++) {
        const key = `m:${T1}:${String(index).padStart(22, "x")}`;
        comments(client).set(key, { au: big, c: NOW, del: true });
        comments(client).set(key, message({ b: `spam ${index}` }));
      }
    });
    const result = checkCommentUpdate(update, server, { now: NOW });
    expect(result).toMatchObject({ ok: true, newMessages: 25 });
  });

  it("keeps a head swap at the thread cap: no net growth", async () => {
    const tid = (index: number) => String(index).padStart(22, "h");
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      comments: "on",
      now: () => NOW,
    });
    const { server } = pair((doc) => {
      // Stored past the cap (before the validator): one head over.
      for (let index = 0; index <= SERVER_LIMITS.threads; index++)
        comments(doc).set(`t:${tid(index)}`, head());
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await guard.afterLoadDocument({
        document: server,
        documentName: SHARE,
      } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
      const writer = new Y.Doc();
      Y.applyUpdate(writer, Y.encodeStateAsUpdate(server));
      // Applied without the pre-check: one head deleted, one added.
      Y.applyUpdate(
        server,
        updateOf(writer, () => {
          comments(writer).delete(`t:${tid(0)}`);
          comments(writer).set(`t:${"N".repeat(22)}`, head());
        }),
      );
      expect(comments(server).has(`t:${"N".repeat(22)}`)).toBe(true);
      expect(comments(server).has(`t:${tid(0)}`)).toBe(false);
      // Growing past it still goes back.
      Y.applyUpdate(
        server,
        updateOf(writer, () => {
          comments(writer).set(`t:${"P".repeat(22)}`, head());
        }),
      );
      expect(comments(server).has(`t:${"P".repeat(22)}`)).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
