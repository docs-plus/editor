/**
 * #399: map entries (element attributes, `Y.Map` values) shaped like no
 * honest write leave the live document and a fresh load of its stored
 * state apart, because Yjs orders a key's chain by arrival. Found by the
 * overlap fuzz with deletes at seed 29703: a forged two-value `level` plus
 * pending structs kept `level="forged"` live and dropped it for every fresh
 * client.
 *
 * The guard refuses an update writing such an entry, and collects one that
 * an update releases from pending (`map-entry-shape.ts`), or drops it when
 * it was planted on the sender's own next clocks. Honest traffic (sets,
 * undo and redo, re-sends, text typed before a sync step 2, a reconnect
 * that re-sends a planted struct) passes untouched, and the check stays
 * linear (#399 review).
 *
 * Timed, so it runs serially (`SERIAL_FILES` in `scripts/unit-tests.ts`).
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import { inspectUpdate } from "@/lib/security/hocus-document-guard";
import { deletedRuns, isForgedMapEntry } from "@/lib/security/map-entry-shape";
import { watchMapEntrySplits } from "@/lib/security/map-entry-split";
import { encodeStateWithoutPending } from "@/lib/security/sync-step2-pending";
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
  paragraphText,
  quiet,
  runOverlapEpisode,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate, type Struct } from "@/tests/helpers/raw-yjs-update";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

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
      // A client that syncs now isn't sent the entry; one that synced
      // before sync step 2 left pending structs out holds it pending.
      const viewer = clientOf(45, encodeStateWithoutPending(server));
      expect(viewer.store.pendingStructs).toBeNull();
      const legacy = clientOf(46, Y.encodeStateAsUpdate(server));
      expect(legacy.store.pendingStructs).not.toBeNull();
      server.on("update", (update: Uint8Array) => {
        Y.applyUpdate(viewer, update);
        Y.applyUpdate(legacy, update);
      });
      for (const update of sets) {
        expect(await send(update)).toBe("ok");
        expect(compareFreshClient(server)).toBe("same");
      }
      expect(
        warn.mock.calls.some(([line]) =>
          String(line).includes("map_entry_collected"),
        ),
      ).toBe(true);
      // The entry became a GC on the server and on both clients.
      for (const doc of [server, viewer, legacy]) {
        const structs = doc.store.clients.get(ATTACKER) ?? [];
        expect(structs.at(-1)).toBeInstanceOf(Y.GC);
        expect(doc.store.pendingStructs).toBeNull();
      }
      expect(level(server)).toBe(level(fresh(server)));
      for (const doc of [viewer, legacy]) {
        expect(fragment(doc)).toBe(fragment(server));
        expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(server));
      }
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

describe("a forged entry planted on the sender's own next clocks", () => {
  /**
   * Someone who reads client 703's id from awareness plants an entry at
   * its next clock, anchored on the clock before: it waits for 703.
   */
  const planted = encodeUpdate([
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
  /** 703 sets the heading's level: its own next clock releases the entry. */
  const own = (clock: number, value: number, origin = LEVEL): Struct => ({
    kind: "item",
    origin: clock === 0 ? origin : { client: 703, clock: clock - 1 },
    content: { k: "any", vals: [value] },
  });

  it("drops it, so the sender's own clocks land", async () => {
    // Collecting starts at the client's state and would drop the value
    // the releasing update writes there: the planted structs are dropped
    // instead, and the sender's next clocks stay free.
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { server, send } = await guardedServer();
      expect(await send(planted)).toBe("ok");
      expect(
        await send(
          encodeUpdate([{ client: 703, clock: 0, structs: [own(0, 2)] }]),
        ),
      ).toBe("ok");
      expect(level(server)).toBe(2);
      expect(server.store.pendingStructs).toBeNull();
      expect(compareFreshClient(server)).toBe("same");
      // Its next value, at the clock the planted entry took, lands too.
      expect(
        await send(
          encodeUpdate([{ client: 703, clock: 1, structs: [own(1, 3)] }]),
        ),
      ).toBe("ok");
      expect(level(server)).toBe(3);
      expect(level(fresh(server))).toBe(3);
      expect(
        warn.mock.calls.some(([line]) =>
          String(line).includes("map_entry_collected"),
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses a release that also carries a copy of it", async () => {
    // Only a client that synced the server's pending structs could re-send
    // one at its own next clocks; sync step 2 no longer sends them. A GC
    // would drop its own clock and dropping would let the copy land.
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      expect(await send(planted)).toBe("ok");
      const legacy = clientOf(703, Y.encodeStateAsUpdate(server));
      (legacy.getXmlFragment("default").get(0) as Y.XmlElement).setAttribute(
        "level",
        2 as never,
      );
      const step2 = Y.encodeStateAsUpdate(legacy, Y.encodeStateVector(server));
      expect(await send(step2)).toBe("schema_rejected");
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
      isForgedMapEntry(items[index], keys, state, deletedRuns(ds));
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

/** Client 55, whose next clock (0) an attacker anchors on. */
const VICTIM = 55;

/**
 * Structs an attacker plants on the victim's next clock, read from
 * awareness: an entry of two values on it, or an item with it as right
 * origin.
 */
const plantedOnVictim = {
  "two values": encodeUpdate([
    {
      client: 900,
      clock: 0,
      structs: [
        {
          kind: "item",
          origin: { client: VICTIM, clock: 0 },
          content: { k: "any", vals: ["forged1", "forged2"] },
        },
      ],
    },
  ]),
  "a right origin": encodeUpdate([
    {
      client: 900,
      clock: 0,
      structs: [
        {
          kind: "item",
          origin: { client: 11, clock: 9 },
          rightOrigin: { client: VICTIM, clock: 0 },
          content: { k: "string", s: "x" },
        },
      ],
    },
  ]),
};

const heading = (doc: Y.Doc) =>
  doc.getXmlFragment("default").get(0) as Y.XmlElement;

describe("honest traffic: a reconnect over a struct planted on its next clock", () => {
  for (const [shape, planted] of Object.entries(plantedOnVictim))
    for (const synced of ["now", "before sync step 2 left pending out"])
      it(`passes, planted with ${shape}, synced ${synced}`, async () => {
        // The victim syncs, sets the level offline, and reconnects. A copy
        // synced before holds the planted struct pending, and its sync
        // step 2 re-sends it: a release, not a write.
        const restore = quiet();
        try {
          const { server, send } = await guardedServer();
          expect(await send(planted)).toBe("ok");
          const victim = clientOf(
            VICTIM,
            synced === "now"
              ? encodeStateWithoutPending(server)
              : Y.encodeStateAsUpdate(server),
          );
          expect(victim.store.pendingStructs === null).toBe(synced === "now");
          heading(victim).setAttribute("level", 2 as never);
          const step2 = Y.encodeStateAsUpdate(
            victim,
            Y.encodeStateVector(server),
          );
          expect(await send(step2)).toBe("ok");
          expect(level(server)).toBe(2);
          expect(server.store.pendingStructs).toBeNull();
          expect(compareFreshClient(server)).toBe("same");
          // Every reload re-sends the same device copy: still accepted.
          expect(await send(step2)).toBe("ok");
          expect(level(fresh(server))).toBe(2);
        } finally {
          restore();
        }
      });
});

describe("the client whose update releases a planted struct", () => {
  /**
   * The reviewer's race: the victim sets the level online, and another
   * client's typing reaches the victim before the collected struct does.
   */
  async function race(sync: (server: Y.Doc) => Uint8Array) {
    const { server, send } = await guardedServer();
    expect(await send(plantedOnVictim["two values"])).toBe("ok");
    const victim = clientOf(VICTIM, sync(server));
    const writer = clientOf(77, sync(server));
    const broadcasts: Uint8Array[] = [];
    server.on("update", (update: Uint8Array) => broadcasts.push(update));
    const set = captured(victim, () =>
      heading(victim).setAttribute("level", 2 as never),
    );
    const typed = captured(writer, () => paragraphText(writer).insert(0, "w"));
    expect(await send(typed)).toBe("ok");
    expect(await send(set)).toBe("ok");
    for (const update of broadcasts) Y.applyUpdate(victim, update);
    // The victim's next value is anchored on whatever it shows now.
    const again = captured(victim, () =>
      heading(victim).setAttribute("level", 3 as never),
    );
    expect(await send(again)).toBe("ok");
    for (const update of broadcasts.splice(0)) Y.applyUpdate(victim, update);
    return { server, victim };
  }

  it("converges: sync step 2 never hands it the planted struct", async () => {
    const restore = quiet();
    try {
      const { server, victim } = await race(encodeStateWithoutPending);
      expect(level(server)).toBe(3);
      expect(level(victim)).toBe(3);
      expect(level(fresh(server))).toBe(3);
      expect(fragment(victim)).toBe(fragment(server));
    } finally {
      restore();
    }
  });

  it("still diverges with a copy synced before that (a known gap)", async () => {
    // A device copy synced while sync step 2 still carried pending structs
    // integrates the planted entry as soon as it has its own next clock,
    // before the server's GC arrives. The server and fresh loads agree;
    // that one copy shows the forged value until it reloads from the
    // server, and its next set, anchored on it, never reaches the server.
    const restore = quiet();
    try {
      const { server, victim } = await race(Y.encodeStateAsUpdate);
      expect(level(server)).toBe(2);
      expect(level(fresh(server))).toBe(2);
      expect(level(victim)).toBe(3);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

describe("the guard's cost", () => {
  /**
   * N entries of two values, each wholly deleted by a range of its own
   * listed in reverse: copying and sorting the client's ranges per entry
   * made it N × R (a 533 KB frame took 6.3 s against 20 ms in Yjs).
   * Anchored on a client nobody sent yet, the run waits, and a one-value
   * update releases it.
   */
  function deletedEntries(
    n: number,
    anchor: { client: number; clock: number },
  ) {
    const structs: Struct[] = [];
    for (let i = 0; i < n; i++) {
      structs.push({
        kind: "item",
        origin: i === 0 ? anchor : { client: 777, clock: 3 * (i - 1) + 1 },
        content: { k: "any", vals: [0, 0] },
      });
      structs.push({ kind: "gc", len: 1 });
    }
    const ranges: [number, number][] = [];
    for (let i = n - 1; i >= 0; i--) ranges.push([3 * i, 2]);
    return encodeUpdate(
      [{ client: 777, clock: 0, structs }],
      [{ client: 777, ranges }],
    );
  }
  const n = 20_000;

  it("stays linear for an update writing thousands of deleted runs", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const update = deletedEntries(n, KEY_K);
      const elapsed = fastestOf(() => {
        const started = performance.now();
        expect(inspectUpdate(update, { document: server })?.names).toEqual([]);
        return performance.now() - started;
      }, budget(300));
      expect(elapsed).toBeLessThan(budget(300));
      expect(await send(update)).toBe("ok");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });

  it("stays linear for an update releasing them from pending", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      expect(await send(deletedEntries(n, { client: 601, clock: 0 }))).toBe(
        "ok",
      );
      expect(server.store.pendingStructs).not.toBeNull();
      const release = encodeUpdate([
        {
          client: 601,
          clock: 0,
          structs: [
            { kind: "item", origin: KEY_K, content: { k: "any", vals: [1] } },
          ],
        },
      ]);
      const elapsed = fastestOf(() => {
        const started = performance.now();
        expect(inspectUpdate(release, { document: server })?.names).toEqual([]);
        return performance.now() - started;
      }, budget(300));
      expect(elapsed).toBeLessThan(budget(300));
      expect(await send(release)).toBe("ok");
      expect(server.store.pendingStructs).toBeNull();
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });

  it("stays linear for structs overlapping as many pending ones", async () => {
    // The overlap check (`update-overlap.ts`) compared each struct with
    // every pending struct of its client: 20,000 re-sent pending structs
    // took 0.7 s against 5 ms in Yjs.
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const structs: Struct[] = Array.from({ length: n }, (_, i) => ({
        kind: "item",
        origin: { client: 600, clock: i },
        content: { k: "string", s: "z" },
      }));
      const waiting = encodeUpdate([{ client: 777, clock: 0, structs }]);
      expect(await send(waiting)).toBe("ok");
      const elapsed = fastestOf(() => {
        const started = performance.now();
        expect(inspectUpdate(waiting, { document: server })?.overlap).toBe(
          false,
        );
        return performance.now() - started;
      }, budget(300));
      expect(elapsed).toBeLessThan(budget(300));
    } finally {
      restore();
    }
  });
});
