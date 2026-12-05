/**
 * Production hotfix: an update overlapping a struct Yjs holds pending.
 *
 * Update A writes a new client's clocks 0-1 under a parent nobody sends, so
 * Yjs keeps it pending forever. Update B writes the same client's clock 0
 * somewhere else (the editor fragment, or another person's map key). The
 * live document stays clean, but `encodeStateAsUpdate` merges the pending
 * structs, `mergeUpdates` slices A after B's clock and drops its parent,
 * and the slice lands where B is: loose text in the editor fragment (y-tiptap
 * throws, so new visitors can't open the document) or a value at the map key.
 * That state is what sync step 2 sends fresh clients and what is stored.
 *
 * The guard refuses an update rewriting integrated clocks with another
 * placement, and cuts pending structs an update rewrites with another
 * placement or content before applying it (#414): either way only one of
 * the two is ever held. Re-sends of honest clients repeat the same item
 * chain and pass.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { yDocToProseMirror } from "@/lib/headless/headless-schema";
import { hasConflictingOverlap } from "@/lib/security/update-overlap";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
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
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

const ATTACKER = 7101;
const NOBODY = 7102;

/** A: clocks 0-1 under a parent nobody sends (pending forever). */
const pendingForever = (
  content: Parameters<typeof encodeUpdate>[0][0]["structs"][0],
) => encodeUpdate([{ client: ATTACKER, clock: 0, structs: [content] }]);

describe("updates overlapping pending structs", () => {
  it("keeps loose text from fresh clients, in either order", async () => {
    const restore = quiet();
    try {
      const A = pendingForever({
        kind: "item",
        parent: { client: NOBODY, clock: 3 },
        content: { k: "string", s: "zz" },
      });
      const B = encodeUpdate([
        {
          client: ATTACKER,
          clock: 0,
          structs: [
            {
              kind: "item",
              parent: "default",
              content: { k: "type", ref: 3, name: "paragraph" },
            },
          ],
        },
      ]);
      for (const [first, second, outcome] of [
        // Pending first: A is cut and B lands.
        [A, B, "ok"],
        [B, A, "update_overlap"],
      ] as const) {
        const { server, send } = await guardedServer();
        expect(await send(first)).toBe("ok");
        expect(await send(second)).toBe(outcome);
        expect(server.store.pendingStructs).toBeNull();
        expect(compareFreshClient(server)).toBe("same");
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
        expect(() => yDocToProseMirror(fresh)).not.toThrow();
      }
    } finally {
      restore();
    }
  });

  it("keeps a value from landing at another person's map key", async () => {
    const restore = quiet();
    try {
      for (const order of ["pending first", "pending second"]) {
        const { server, send } = await guardedServer();
        const live = server.getMap("comments")._map.get("k") as Y.Item;
        const A = pendingForever({
          kind: "item",
          // A list run: a run under a key is refused on its own (#399).
          parent: { client: NOBODY, clock: 3 },
          content: { k: "any", vals: [{ v: 1 }, "forged"] },
        });
        // An "unchanged" re-write of Alice's value, anchored on it.
        const B = encodeUpdate([
          {
            client: ATTACKER,
            clock: 0,
            structs: [
              {
                kind: "item",
                origin: { client: live.id.client, clock: live.id.clock },
                content: { k: "any", vals: ["alice"] },
              },
            ],
          },
        ]);
        const [first, second] = order === "pending first" ? [A, B] : [B, A];
        expect(await send(first)).toBe("ok");
        expect(await send(second)).toBe(
          order === "pending first" ? "ok" : "update_overlap",
        );
        expect(server.store.pendingStructs).toBeNull();
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
        expect(fresh.getMap("comments").get("k")).toBe("alice");
        expect(compareFreshClient(server)).toBe("same");
      }
    } finally {
      restore();
    }
  });

  it("refuses an item over a collected clock it could hang off or wait on", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      expect(
        await send(
          encodeUpdate([
            { client: ATTACKER, clock: 0, structs: [{ kind: "gc", len: 2 }] },
          ]),
        ),
      ).toBe("ok");
      // A repeat waiting on a missing id would hold clock 2 pending live
      // while fresh clients, whose merge drops the repeat, integrate it.
      const repeat = encodeUpdate([
        {
          client: ATTACKER,
          clock: 1,
          structs: [
            {
              kind: "item",
              origin: { client: NOBODY, clock: 0 },
              content: { k: "string", s: "z" },
            },
            {
              kind: "item",
              parent: "comments",
              parentSub: "k",
              content: { k: "any", vals: ["forged"] },
            },
          ],
        },
      ]);
      expect(await send(repeat)).toBe("update_overlap");
      // Past the collected clocks, anchored elsewhere: the remainder would
      // integrate next to a collected struct.
      const remainder = encodeUpdate([
        {
          client: ATTACKER,
          clock: 1,
          structs: [
            {
              kind: "item",
              parent: "comments",
              parentSub: "x",
              content: { k: "any", vals: [1, 2] },
            },
          ],
        },
      ]);
      expect(await send(remainder)).toBe("update_overlap");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

/**
 * Re-sends of clocks the server collected since. A refusal is retryable
 * (`update_overlap`), but a full repeat must pass outright.
 */
describe("honest re-sends over collected clocks", () => {
  for (const order of ["typed, then deleted", "deleted, then typed"])
    it(`pass when sync step 2 races a delete (${order})`, async () => {
      const restore = quiet();
      try {
        const base = fuzzBase();
        const { server, send } = await guardedServer(base);
        const alice = clientOf(22, base);
        const bob = clientOf(33, base);
        // The server sent its sync step 1 with this vector.
        const vector = Y.encodeStateVector(server);
        const typed = captured(bob, () => paragraphText(bob).insert(9, "Q"));
        const deleted = captured(alice, () =>
          alice.getXmlFragment("default").delete(1, 1),
        );
        const sends =
          order === "typed, then deleted" ? [typed, deleted] : [deleted, typed];
        for (const update of sends) expect(await send(update)).toBe("ok");
        // Bob's sync step 2 re-sends "Q", which the server collected.
        expect(await send(Y.encodeStateAsUpdate(bob, vector))).toBe("ok");
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        restore();
      }
    });

  it("retry once when the re-send runs past the collected clocks", async () => {
    const restore = quiet();
    try {
      const base = fuzzBase();
      const { server, send, hints } = await guardedServer(base);
      const alice = clientOf(22, base);
      const bob = clientOf(33, base);
      const vector = Y.encodeStateVector(server);
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "Q"))),
      ).toBe("ok");
      // Typed before the step 2: "QR" is one struct in Bob's copy.
      paragraphText(bob).insert(10, "R");
      expect(
        await send(
          captured(alice, () => alice.getXmlFragment("default").delete(1, 1)),
        ),
      ).toBe("ok");
      // "QR" is one struct: past the collected "Q", it can't be checked.
      expect(await send(Y.encodeStateAsUpdate(bob, vector))).toBe(
        "update_overlap",
      );
      // The retry's sync step 2 diffs against the server's new vector; "R"
      // is anchored on the collected "Q", so it hints (#421) and Bob
      // re-issues once.
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("update_overlap");
      expect(hints).toEqual([{ client: 33, clock: 0, kind: "gc" }]);
      reissueClocks(bob, hints[0]);
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("ok");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });

  it("pass when a restart lost updates and two clients resync", async () => {
    const restore = quiet();
    try {
      const base = fuzzBase();
      const alice = clientOf(22, base);
      const bob = clientOf(33, base);
      const carol = clientOf(44, base);
      // Bob typed, Alice and Carol received it, Alice deleted the
      // paragraph; then the server restarted from before all of it.
      const typed = captured(bob, () => paragraphText(bob).insert(9, "XYZ"));
      Y.applyUpdate(alice, typed);
      Y.applyUpdate(carol, typed);
      alice.getXmlFragment("default").delete(1, 1);
      const { server, send } = await guardedServer(base);
      const vector = Y.encodeStateVector(server);
      // Both connect at once: their step 2s are diffed against one vector.
      expect(await send(Y.encodeStateAsUpdate(alice, vector))).toBe("ok");
      expect(await send(Y.encodeStateAsUpdate(carol, vector))).toBe("ok");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

describe("an overlap that also writes a disallowed root", () => {
  for (const [mode, reason] of [
    ["on", "schema_rejected"],
    ["log", "update_overlap"],
  ] as const)
    it(`closes with ${reason} when the allowlist is ${mode}`, async () => {
      const restore = quiet();
      try {
        const { send } = await guardedServer(fuzzBase(), {
          rootAllowlist: mode,
        });
        // An integrated struct, then an update overlapping it that also
        // writes a root nobody allows. (Against a pending struct there is no
        // overlap left: the pending one is cut, #414.)
        expect(
          await send(
            encodeUpdate([
              {
                client: ATTACKER,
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
          ),
        ).toBe("ok");
        // Clock 0 placed elsewhere, then clock 1 at a root nobody allows.
        const evil = encodeUpdate([
          {
            client: ATTACKER,
            clock: 0,
            structs: [
              {
                kind: "item",
                parent: "comments",
                parentSub: "q",
                content: { k: "any", vals: [1] },
              },
              {
                kind: "item",
                parent: "evilroot",
                parentSub: "k",
                content: { k: "any", vals: [1] },
              },
            ],
          },
        ]);
        expect(await send(evil)).toBe(reason);
      } finally {
        restore();
      }
    });
});

describe("honest re-sends that overlap", () => {
  it("pass while the server holds a client's update pending", async () => {
    const restore = quiet();
    try {
      // A restart lost Alice's paragraph; Bob, who has it, types in it
      // before his sync step 2, then re-sends, then resyncs.
      const { server, send } = await guardedServer();
      const stored = Y.encodeStateAsUpdate(server);
      const alice = new Y.Doc();
      Y.applyUpdate(alice, stored);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("lost")]);
      alice.getXmlFragment("default").push([paragraph]);
      const bob = new Y.Doc();
      Y.applyUpdate(bob, Y.encodeStateAsUpdate(alice));
      const updates: Uint8Array[] = [];
      bob.on("update", (update: Uint8Array) => updates.push(update));
      const text = (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
      text.insert(4, " words");
      text.insert(10, " more");
      expect(await send(updates[0])).toBe("ok");
      expect(server.store.pendingStructs).not.toBeNull();
      // The same update again, then both merged, then deleted since.
      expect(await send(updates[0])).toBe("ok");
      expect(await send(Y.mergeUpdates(updates))).toBe("ok");
      text.delete(4, 11);
      expect(compareFreshClient(server)).toBe("same");
      // Sync step 2: everything the server lacks, Alice's paragraph too.
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("ok");
      expect(server.store.pendingStructs).toBeNull();
      expect(server.getXmlFragment("default").toString()).toBe(
        bob.getXmlFragment("default").toString(),
      );
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });

  it("pass when a live update races the sync step 2 repeating it", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const vector = Y.encodeStateVector(server);
      const updates: Uint8Array[] = [];
      client.on("update", (update: Uint8Array) => updates.push(update));
      const text = (
        client.getXmlFragment("default").get(1) as Y.XmlElement
      ).get(0) as Y.XmlText;
      text.insert(0, "abc");
      expect(await send(updates[0])).toBe("ok");
      text.insert(3, "def");
      client.getMap("comments").set("mine", "value");
      // Sync step 2 against the vector from before the live update.
      expect(await send(Y.encodeStateAsUpdate(client, vector))).toBe("ok");
      expect(await send(Y.mergeUpdates(updates))).toBe("ok");
      expect(server.getXmlFragment("default").toString()).toBe(
        client.getXmlFragment("default").toString(),
      );
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });

  it("costs a state lookup per struct when nothing overlaps", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fuzzBase());
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(doc));
    let update: Uint8Array = new Uint8Array();
    client.on("update", (next: Uint8Array) => {
      update = next;
    });
    client.getMap("comments").set("new", "value");
    expect(hasConflictingOverlap(Y.decodeUpdate(update).structs, doc)).toBe(
      false,
    );
  });
});

describe("fresh clients match the live document", () => {
  it("over fuzzed update sequences", async () => {
    const restore = quiet();
    const stats = emptyFuzzStats();
    try {
      for (let seed = 1; seed <= 1500; seed++)
        await runOverlapEpisode(seed, stats);
    } finally {
      restore();
    }
    expect(stats.first).toBeNull();
    expect(stats.applyThrows).toBe(0);
    for (const check of [
      "unloadable",
      "fragment",
      "comments",
      "prosemirror",
      "viewer",
    ] as const)
      expect(stats.checks[check]).toBe(0);
    // The fuzz reaches the cases it is for.
    expect(stats.pendingSteps).toBeGreaterThan(5000);
    expect(stats.accepted).toBeGreaterThan(5000);
    expect(stats.refused).toBeGreaterThan(3000);
  }, 60_000);

  it("over fuzzed sequences with deletes, without a live apply throwing", async () => {
    // Deletes make the server collect children of deleted types and split
    // items: a struct re-sent over a collected run (#378) or a split map
    // entry under a deleted type must never throw inside applyUpdate.
    const restore = quiet();
    const stats = emptyFuzzStats();
    try {
      for (let seed = 1; seed <= 1500; seed++)
        await runOverlapEpisode(seed, stats, { deletes: true });
    } finally {
      restore();
    }
    expect(stats.first).toBeNull();
    expect(stats.applyThrows).toBe(0);
    expect(stats.accepted).toBeGreaterThan(8000);
  }, 60_000);

  it("over fuzzed sequences aimed at map entries (#399)", async () => {
    // Items in, before and across keys' chains, pending on a late client
    // that sets values: a forged entry, written or released from pending,
    // must never leave a key's value apart for fresh clients.
    const restore = quiet();
    const stats = emptyFuzzStats();
    try {
      for (let seed = 1; seed <= 1500; seed++)
        await runOverlapEpisode(seed, stats, { deletes: true, maps: true });
    } finally {
      restore();
    }
    expect(stats.first).toBeNull();
    expect(stats.applyThrows).toBe(0);
    expect(stats.checks.same).toBe(stats.sent);
    expect(stats.pendingSteps).toBeGreaterThan(5000);
    expect(stats.accepted).toBeGreaterThan(5000);
  }, 60_000);
});
