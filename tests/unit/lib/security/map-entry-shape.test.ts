/**
 * #399: map entries (element attributes, `Y.Map` values) shaped like no
 * honest write leave the live document and a fresh load of its stored
 * state apart, because Yjs orders a key's chain by arrival. Found by the
 * overlap fuzz with deletes at seed 29703: a forged two-value `level` plus
 * pending structs kept `level="forged"` live and dropped it for every fresh
 * client.
 *
 * The guard refuses an update writing such an entry, and collects one that
 * an update releases from pending (`map-entry-shape.ts`). Honest traffic
 * (sets, undo and redo, re-sends, text typed before a sync step 2) passes
 * untouched.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import { isForgedMapEntry } from "@/lib/security/map-entry-shape";
import { watchMapEntrySplits } from "@/lib/security/map-entry-split";
import {
  createMapKeyResolver,
  createUpdateLookup,
} from "@/lib/security/update-roots";
import {
  captured,
  clientOf,
  compareFreshClient,
  emptyFuzzStats,
  fuzzBase,
  guardedServer,
  quiet,
  runOverlapEpisode,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

/** The heading's `level` value in `fuzzBase` (client 11). */
const LEVEL = { client: 11, clock: 7 };
/** Comment keys `t:T` and `k` (client 22). */
const KEY_T = { client: 22, clock: 0 };
const KEY_K = { client: 22, clock: 1 };

const fragment = (doc: Y.Doc) => doc.getXmlFragment("default").toString();
/** The heading's `level`: values are numbers, forged ones anything. */
const level = (doc: Y.Doc): unknown =>
  (doc.getXmlFragment("default").get(0) as Y.XmlElement).getAttribute("level");
const fresh = (doc: Y.Doc) => clientOf(98, Y.encodeStateAsUpdate(doc));

/** Applies `updates` to a plain Yjs document holding `fuzzBase`. */
function plain(updates: Uint8Array[]): Y.Doc {
  const doc = clientOf(99, fuzzBase());
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc;
}

/** The updates the guard accepted at seed 29703 (deletes on), in order. */
const seed29703 = [
  encodeUpdate([
    {
      client: 501,
      clock: 0,
      structs: [
        {
          kind: "item",
          origin: LEVEL,
          content: { k: "any", vals: [{ v: 1 }, "forged"] },
        },
        {
          kind: "item",
          parent: KEY_T,
          content: { k: "any", vals: [{ v: 1 }, "forged"] },
        },
      ],
    },
  ]),
  encodeUpdate([
    {
      client: 502,
      clock: 0,
      structs: [
        {
          kind: "item",
          parent: { client: 501, clock: 3 },
          content: { k: "any", vals: [{ v: 1 }, "forged"] },
        },
      ],
    },
  ]),
  encodeUpdate([
    {
      client: 501,
      clock: 4,
      structs: [
        {
          kind: "item",
          parent: { client: 600, clock: 3 },
          content: { k: "type", ref: 3, name: "paragraph" },
        },
        {
          kind: "item",
          parent: "default",
          content: { k: "type", ref: 3, name: "paragraph" },
        },
        { kind: "gc", len: 2 },
      ],
    },
  ]),
  encodeUpdate([
    {
      client: 502,
      clock: 4,
      structs: [
        { kind: "item", origin: LEVEL, content: { k: "type", ref: 6 } },
        {
          kind: "item",
          parent: { client: 600, clock: 3 },
          content: { k: "deleted", len: 1 },
        },
      ],
    },
  ]),
  encodeUpdate([], [{ client: 502, ranges: [[0, 1]] }]),
  encodeUpdate([
    {
      client: 601,
      clock: 0,
      structs: [
        {
          kind: "item",
          parent: "default",
          content: { k: "type", ref: 3, name: "paragraph" },
        },
      ],
    },
  ]),
  encodeUpdate([
    {
      client: 500,
      clock: 0,
      structs: [
        {
          kind: "item",
          rightOrigin: { client: 501, clock: 1 },
          content: { k: "string", s: "zz" },
        },
      ],
    },
  ]),
  encodeUpdate([
    {
      client: 502,
      clock: 2,
      structs: [
        {
          kind: "item",
          rightOrigin: KEY_K,
          content: { k: "string", s: "zz" },
        },
      ],
    },
  ]),
];

describe("seed 29703 of the overlap fuzz (#399)", () => {
  it("leaves the live document and a fresh load apart in plain Yjs", () => {
    const live = plain(seed29703);
    expect(level(live)).toBe("forged");
    expect(level(fresh(live))).toBeUndefined();
    expect(compareFreshClient(live)).toBe("fragment");
  });

  it("refuses the two-value attribute that starts it", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      expect(await send(seed29703[0])).toBe("schema_rejected");
      expect(level(server)).toBe(1);
    } finally {
      restore();
    }
  });

  it("keeps every step of the seed's episode the same for fresh clients", async () => {
    const restore = quiet();
    const stats = emptyFuzzStats();
    try {
      await runOverlapEpisode(29703, stats, { deletes: true });
    } finally {
      restore();
    }
    expect(stats.first).toBeNull();
    expect(stats.applyThrows).toBe(0);
    expect(stats.checks.same).toBe(stats.sent);
  });
});

describe("an entry with a right origin", () => {
  /** Map fuzz seed 478: every item is one value long. */
  const seed478 = [
    encodeUpdate([
      {
        client: 500,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: KEY_K,
            content: { k: "type", ref: 3, name: "paragraph" },
          },
          {
            kind: "item",
            rightOrigin: KEY_K,
            content: { k: "deleted", len: 2 },
          },
        ],
      },
    ]),
    encodeUpdate([
      {
        client: 501,
        clock: 0,
        structs: [
          {
            kind: "item",
            rightOrigin: { client: 500, clock: 0 },
            content: { k: "type", ref: 6 },
          },
          {
            kind: "item",
            rightOrigin: KEY_T,
            content: { k: "type", ref: 3, name: "paragraph" },
          },
        ],
      },
    ]),
    encodeUpdate([
      {
        client: 502,
        clock: 0,
        structs: [
          { kind: "item", parent: KEY_T, content: { k: "string", s: "z" } },
          { kind: "item", origin: KEY_K, content: { k: "deleted", len: 1 } },
          {
            kind: "item",
            origin: KEY_T,
            content: { k: "type", ref: 3, name: "paragraph" },
          },
        ],
      },
    ]),
  ];

  it("leaves a fresh load apart in plain Yjs, even one value long", () => {
    expect(compareFreshClient(plain(seed478))).toBe("comments");
  });

  it("is refused, deleted content included", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const before = Y.encodeStateAsUpdate(server);
      expect(await send(seed478[0])).toBe("schema_rejected");
      expect(await send(seed478[1])).toBe("schema_rejected");
      expect(Y.encodeStateAsUpdate(server)).toEqual(before);
    } finally {
      restore();
    }
  });

  it("is refused for a list item whose right origin is an entry", async () => {
    // Map fuzz seed 6308: placed in the fragment after a paragraph, with
    // the heading's `level` as its right origin.
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const paragraph = server.getXmlFragment("default").get(1) as Y.XmlElement;
      const crossed = encodeUpdate([
        {
          client: 502,
          clock: 0,
          structs: [
            {
              kind: "item",
              origin: paragraph._item?.id,
              rightOrigin: LEVEL,
              content: { k: "type", ref: 3, name: "paragraph" },
            },
          ],
        },
      ]);
      expect(await send(crossed)).toBe("schema_rejected");
    } finally {
      restore();
    }
  });
});

describe("a forged entry released from pending", () => {
  const ATTACKER = 502;
  const LATE = 601;
  /**
   * A value of `level`, then an entry with a right origin on the late
   * client's next clock: its key is unknown, so it waits.
   */
  const planted = encodeUpdate([
    {
      client: ATTACKER,
      clock: 0,
      structs: [
        { kind: "item", origin: LEVEL, content: { k: "any", vals: [5] } },
        {
          kind: "item",
          rightOrigin: { client: LATE, clock: 1 },
          content: { k: "string", s: "z" },
        },
      ],
    },
  ]);
  /** The late client's sets of `level`: the second releases the entry. */
  const sets = [
    encodeUpdate([
      {
        client: LATE,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: { client: ATTACKER, clock: 0 },
            content: { k: "any", vals: ["late"] },
          },
        ],
      },
    ]),
    encodeUpdate([
      {
        client: LATE,
        clock: 1,
        structs: [
          {
            kind: "item",
            origin: { client: LATE, clock: 0 },
            content: { k: "any", vals: [6] },
          },
        ],
      },
    ]),
    // A concurrent set, made against the original value.
    encodeUpdate([
      {
        client: LATE,
        clock: 2,
        structs: [
          { kind: "item", origin: LEVEL, content: { k: "any", vals: [4] } },
        ],
      },
    ]),
  ];

  it("leaves a fresh load apart in plain Yjs", () => {
    const live = plain([planted, ...sets]);
    expect(level(live)).toBe(6);
    expect(level(fresh(live))).toBeUndefined();
  });

  it("is collected before the update releasing it, for every copy", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { server, send } = await guardedServer();
      // An honest client can't tell it from text typed before a sync step 2.
      expect(await send(planted)).toBe("ok");
      expect(server.store.pendingStructs).not.toBeNull();
      // A client that syncs now holds the entry pending too.
      const viewer = clientOf(45, Y.encodeStateAsUpdate(server));
      expect(viewer.store.pendingStructs).not.toBeNull();
      server.on("update", (update: Uint8Array) =>
        Y.applyUpdate(viewer, update),
      );
      for (const update of sets) {
        expect(await send(update)).toBe("ok");
        expect(compareFreshClient(server)).toBe("same");
      }
      expect(
        warn.mock.calls.some(([line]) =>
          String(line).includes("map_entry_collected"),
        ),
      ).toBe(true);
      // The entry became a GC on the server and on the viewer.
      for (const doc of [server, viewer]) {
        const structs = doc.store.clients.get(ATTACKER) ?? [];
        expect(structs.at(-1)).toBeInstanceOf(Y.GC);
        expect(doc.store.pendingStructs).toBeNull();
      }
      expect(level(server)).toBe(level(fresh(server)));
      expect(fragment(viewer)).toBe(fragment(server));
      expect(Y.encodeStateVector(viewer)).toEqual(Y.encodeStateVector(server));
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses an update that releases it and writes another", async () => {
    // The release carries an entry of its own, keyed only through the
    // pending one: the update itself is refused.
    const restore = quiet();
    try {
      const { send } = await guardedServer();
      expect(await send(planted)).toBe("ok");
      expect(await send(sets[0])).toBe("ok");
      const releaseAndWrite = encodeUpdate([
        {
          client: LATE,
          clock: 1,
          structs: [
            {
              kind: "item",
              origin: { client: LATE, clock: 0 },
              content: { k: "any", vals: [6] },
            },
            {
              kind: "item",
              rightOrigin: { client: ATTACKER, clock: 1 },
              content: { k: "any", vals: [7] },
            },
          ],
        },
      ]);
      expect(await send(releaseAndWrite)).toBe("schema_rejected");
    } finally {
      restore();
    }
  });
});

describe("a forged entry waiting on its own client's clocks", () => {
  it("refuses the update that releases it rather than drop that update", async () => {
    // Collecting starts at the client's state, so it would drop the value
    // the releasing update writes there: that update is refused instead.
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const waiting = encodeUpdate([
        {
          client: 703,
          clock: 1,
          structs: [
            {
              kind: "item",
              rightOrigin: { client: 703, clock: 0 },
              content: { k: "string", s: "z" },
            },
          ],
        },
      ]);
      const release = encodeUpdate([
        {
          client: 703,
          clock: 0,
          structs: [
            { kind: "item", origin: LEVEL, content: { k: "any", vals: [2] } },
          ],
        },
      ]);
      expect(await send(waiting)).toBe("ok");
      expect(await send(release)).toBe("schema_rejected");
      expect(level(server)).toBe(1);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

describe("isForgedMapEntry", () => {
  /** The decoded items of `update` and a resolver against `fuzzBase`. */
  function decode(update: Uint8Array) {
    const doc = clientOf(99, fuzzBase());
    const { structs, ds } = Y.decodeUpdate(update);
    const keys = createMapKeyResolver(doc, createUpdateLookup(structs, doc));
    const items = structs.filter((s): s is Y.Item => s instanceof Y.Item);
    return (index = 0, state = 0) =>
      isForgedMapEntry(items[index], keys, state, ds);
  }
  const run = (vals: unknown[], deleted: [number, number][] = []) =>
    encodeUpdate(
      [
        {
          client: 700,
          clock: 0,
          structs: [
            { kind: "item", origin: LEVEL, content: { k: "any", vals } },
          ],
        },
      ],
      deleted.length > 0 ? [{ client: 700, ranges: deleted }] : [],
    );

  it("takes one value, or a run the update deletes whole", () => {
    expect(decode(run([2]))()).toBe(false);
    expect(decode(run([2, 3], [[0, 2]]))()).toBe(false);
    expect(
      decode(
        run(
          [2, 3, 4],
          [
            [0, 1],
            [1, 2],
          ],
        ),
      )(),
    ).toBe(false);
  });

  it("flags a live run, or one the update deletes in part", () => {
    expect(decode(run([2, 3]))()).toBe(true);
    expect(decode(run([2, 3], [[1, 1]]))()).toBe(true);
  });

  it("counts only the part past the server's state", () => {
    expect(decode(run([2, 3]))(0, 1)).toBe(false);
    expect(decode(run([2, 3, 4]))(0, 1)).toBe(true);
  });

  it("takes deleted content and runs in a list", () => {
    const deleted = encodeUpdate([
      {
        client: 700,
        clock: 0,
        structs: [
          { kind: "item", origin: LEVEL, content: { k: "deleted", len: 3 } },
        ],
      },
    ]);
    expect(decode(deleted)()).toBe(false);
    const text = encodeUpdate([
      {
        client: 700,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: { client: 11, clock: 9 },
            rightOrigin: { client: 11, clock: 10 },
            content: { k: "string", s: "zz" },
          },
        ],
      },
    ]);
    expect(decode(text)()).toBe(false);
  });

  it("waits while the key is not known", () => {
    const waiting = encodeUpdate([
      {
        client: 700,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: { client: 600, clock: 0 },
            rightOrigin: { client: 600, clock: 1 },
            content: { k: "any", vals: [2, 3] },
          },
        ],
      },
    ]);
    expect(decode(waiting)()).toBe(false);
  });
});

describe("honest traffic", () => {
  it("passes the guard: sets, undo and redo, re-sends, a deleted heading", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { server, send } = await guardedServer();
      let repaired = 0;
      watchMapEntrySplits(server, (removed) => {
        repaired += removed;
      });
      const alice = clientOf(44, fuzzBase());
      const bob = clientOf(55, fuzzBase());
      // Undo keeps the values it replaced, so Alice's sets of one key merge
      // into deleted runs longer than 1, in her live updates and re-sends.
      const undo = new Y.UndoManager(
        [alice.getXmlFragment("default"), alice.getMap("comments")],
        { captureTimeout: 0 },
      );
      const heading = (doc: Y.Doc) =>
        doc.getXmlFragment("default").get(0) as Y.XmlElement;
      const sent: Uint8Array[] = [];
      const results: string[] = [];
      const exchange = async (from: Y.Doc, change: () => void) => {
        const update = captured(from, change);
        sent.push(update);
        results.push(await send(update));
        for (const peer of [alice, bob])
          if (peer !== from) Y.applyUpdate(peer, update);
      };
      for (const value of [2, 3, 4])
        await exchange(alice, () =>
          heading(alice).setAttribute("level", value as never),
        );
      // Several sets of one key in one transaction.
      await exchange(alice, () => {
        for (const value of ["a", "b", "c"])
          alice.getMap("comments").set("k", value);
      });
      await exchange(bob, () => heading(bob).setAttribute("level", 5 as never));
      await exchange(alice, () => undo.undo());
      await exchange(alice, () => undo.undo());
      await exchange(alice, () => undo.redo());
      await exchange(bob, () => bob.getMap("comments").set("k", "bob"));
      await exchange(alice, () => alice.getMap("comments").delete("k"));
      // Text typed in the middle of the paragraph, and pasted.
      await exchange(bob, () =>
        (
          (bob.getXmlFragment("default").get(1) as Y.XmlElement).get(
            0,
          ) as Y.XmlText
        ).insert(4, " pasted words"),
      );
      // Re-sends: everything merged, and each full state with its deletes.
      results.push(await send(Y.mergeUpdates(sent)));
      results.push(await send(Y.encodeStateAsUpdate(alice)));
      results.push(await send(Y.encodeStateAsUpdate(bob)));
      await exchange(alice, () => alice.getXmlFragment("default").delete(0, 1));
      // A server without Alice's history takes her merged deleted runs new.
      const empty = await guardedServer();
      results.push(await empty.send(Y.encodeStateAsUpdate(alice)));
      expect(compareFreshClient(empty.server)).toBe("same");
      expect(results.every((result) => result === "ok")).toBe(true);
      expect(repaired).toBe(0);
      expect(fragment(server)).toBe(fragment(alice));
      expect(fragment(bob)).toBe(fragment(alice));
      expect(server.getMap("comments").toJSON()).toEqual(
        alice.getMap("comments").toJSON(),
      );
      expect(compareFreshClient(server)).toBe("same");
      expect(
        warn.mock.calls.some(([line]) => String(line).includes("map_entry")),
      ).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("passes text typed inside text the server lacks, before a sync step 2", async () => {
    // A restart lost Alice's paragraph; Bob, who has it, types in its
    // middle and at its start before his sync step 2. Each item has a right
    // origin and a key the server can't know yet.
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const alice = clientOf(44, Y.encodeStateAsUpdate(server));
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("lost words")]);
      alice.getXmlFragment("default").push([paragraph]);
      const bob = clientOf(55, Y.encodeStateAsUpdate(alice));
      const text = (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
      for (const [index, typed] of [
        [4, " more"],
        [0, "Some "],
        [5, "x"],
      ] as const) {
        expect(await send(captured(bob, () => text.insert(index, typed)))).toBe(
          "ok",
        );
      }
      expect(server.store.pendingStructs).not.toBeNull();
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("ok");
      expect(server.store.pendingStructs).toBeNull();
      expect(fragment(server)).toBe(fragment(bob));
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});
