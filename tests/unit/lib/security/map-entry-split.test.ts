/**
 * Found by the #378 fuzz once it sends deletes: a forged map entry of
 * length 2, split, wedges the document when its parent type is deleted.
 *
 * The entry hangs off the heading's `level` attribute (`11:7` in
 * `fuzzBase`), so it becomes that key's value. Deleting its second half
 * splits it: the left half stays live with a right neighbour. Deleting the
 * heading then makes Yjs collect the key's chain, and `Item.gc` throws on
 * the live half inside transaction cleanup. Yjs leaves that transaction
 * queued and never runs cleanup again, so the document emits no more
 * updates: nothing is broadcast or stored for anyone.
 *
 * `watchMapEntrySplits` (attached by the guard on load) deletes the live
 * half in the transaction that split it, so the broadcast carries the
 * delete and every copy converges.
 *
 * Since #399 the guard refuses such an entry (`map-entry-shape.ts`), so
 * these tests start from a document stored before that, which can still
 * hold one: a delete set, or an item anchored after its first value,
 * splits it.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import { stateLoads } from "@/lib/hocus-persistence";
import { watchMapEntrySplits } from "@/lib/security/map-entry-split";
import {
  captured,
  clientOf,
  compareFreshClient,
  fuzzBase,
  guardedServer,
  quiet,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";
import { budget } from "@/tests/helpers/time-budget";

const ATTACKER = 7301;
const OTHER = 7302;

/** Two values for the heading's `level`, as one item. */
const forged = encodeUpdate([
  {
    client: ATTACKER,
    clock: 0,
    structs: [
      {
        kind: "item",
        origin: { client: 11, clock: 7 },
        content: { k: "any", vals: [1, 2] },
      },
    ],
  },
]);

/** Deletes the second half: the first stays live. */
const splitByDelete = encodeUpdate(
  [],
  [{ client: ATTACKER, ranges: [[1, 1]] }],
);

/** Splits it with a value set after its first value instead. */
const splitByAnchor = encodeUpdate([
  {
    client: OTHER,
    clock: 0,
    structs: [
      {
        kind: "item",
        origin: { client: ATTACKER, clock: 0 },
        content: { k: "any", vals: [3] },
      },
    ],
  },
]);

/** A document stored before #399, holding the forged entry. */
const storedForged = () => Y.mergeUpdates([fuzzBase(), forged]);

/** Deletes the heading (`11:0`) and its text (`11:1`). */
const deleteHeading = encodeUpdate([], [{ client: 11, ranges: [[0, 2]] }]);

const fragment = (doc: Y.Doc) => doc.getXmlFragment("default").toString();

/** Counts the updates `doc` emits. */
function updatesOf(doc: Y.Doc): { count: number } {
  const counter = { count: 0 };
  doc.on("update", () => {
    counter.count += 1;
  });
  return counter;
}

/**
 * A client that receives every update the server broadcasts, in the V1
 * encoding Hocuspocus sends or in V2 (which needs a sorted delete set).
 */
function connectedClient(server: Y.Doc, id: number, v2 = false): Y.Doc {
  const client = clientOf(id, Y.encodeStateAsUpdate(server));
  if (v2)
    server.on("updateV2", (update: Uint8Array) =>
      Y.applyUpdateV2(client, update),
    );
  else
    server.on("update", (update: Uint8Array) => Y.applyUpdate(client, update));
  return client;
}

describe("a split map entry under a deleted type", () => {
  it("wedges a plain Yjs document", () => {
    const doc = clientOf(99, fuzzBase());
    const updates = updatesOf(doc);
    Y.applyUpdate(doc, forged);
    Y.applyUpdate(doc, splitByDelete);
    expect(() => Y.applyUpdate(doc, deleteHeading)).toThrow(/Unexpected/);
    // Cleanup never runs again: later changes emit nothing.
    const before = updates.count;
    doc.getMap("comments").set("after", 1);
    expect(updates.count).toBe(before);
  });

  for (const [how, split] of [
    ["deleting one half", splitByDelete],
    ["an item anchored inside it", splitByAnchor],
  ] as const)
    it(`is repaired on the server when split by ${how}`, async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { server, send } = await guardedServer(storedForged());
        const editor = connectedClient(server, 44);
        const viewer = connectedClient(server, 45, true);
        const updates = updatesOf(server);
        expect(await send(split)).toBe("ok");
        expect(
          warn.mock.calls.some(([line]) =>
            String(line).includes("map_entry_split_repaired"),
          ),
        ).toBe(true);
        // The editor deletes the heading in its own copy, which has the
        // repair: neither copy throws.
        const deleted = captured(editor, () =>
          editor.getXmlFragment("default").delete(0, 1),
        );
        expect(await send(deleted)).toBe("ok");
        // The document still emits, so it still broadcasts and stores.
        const before = updates.count;
        server.getMap("comments").set("after", 1);
        expect(updates.count).toBe(before + 1);
        expect(fragment(editor)).toBe(fragment(server));
        expect(fragment(viewer)).toBe(fragment(server));
        expect(Y.encodeStateVector(viewer)).toEqual(
          Y.encodeStateVector(server),
        );
        expect(stateLoads(Y.encodeStateAsUpdate(server))).toBe(true);
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        warn.mockRestore();
      }
    });

  it("keeps the transaction's delete set sorted for the encoders", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer(storedForged());
      let ranges: [number, number][] = [];
      server.on("afterTransaction", (transaction: Y.Transaction) => {
        ranges = (transaction.deleteSet.clients.get(ATTACKER) ?? []).map(
          ({ clock, len }) => [clock, len],
        );
      });
      // The update deletes clock 1; the repair adds clock 0 after cleanup
      // sorted the set, and sorts it again.
      expect(await send(splitByDelete)).toBe("ok");
      expect(ranges).toEqual([[0, 2]]);
    } finally {
      restore();
    }
  });

  it("is refused when one update forges, splits and deletes", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      const before = Y.encodeStateAsUpdate(server);
      const all = Y.mergeUpdates([forged, splitByDelete, deleteHeading]);
      expect(await send(all)).toBe("schema_rejected");
      expect(Y.encodeStateAsUpdate(server)).toEqual(before);
    } finally {
      restore();
    }
  });

  it("is repaired when one update splits a stored entry and deletes", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer(storedForged());
      const editor = connectedClient(server, 44);
      const updates = updatesOf(server);
      const all = Y.mergeUpdates([splitByDelete, deleteHeading]);
      expect(await send(all)).toBe("ok");
      const before = updates.count;
      server.getMap("comments").set("after", 1);
      expect(updates.count).toBe(before + 1);
      expect(fragment(editor)).toBe(fragment(server));
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

describe("the repair's cost", () => {
  it("stays linear when one update stacks thousands of splits on one key", async () => {
    // A stored forged entry of N values, and one delete-only update with
    // every clock after the first as its own range: N - 1 split halves on
    // one key. A walk that revisits the halves left of each one is
    // quadratic (2.7 s at 40,000 on a laptop, against 0.33 s for Yjs
    // alone) and blocks Hocus for every document.
    const n = 40_000;
    const entry = encodeUpdate([
      {
        client: ATTACKER,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: { client: 11, clock: 7 },
            content: {
              k: "any",
              vals: Array.from({ length: n }, (_, i) => i),
            },
          },
        ],
      },
    ]);
    const stacked = encodeUpdate(
      [],
      [
        {
          client: ATTACKER,
          ranges: Array.from({ length: n - 1 }, (_, i) => [i + 1, 1]),
        },
      ],
    );
    const restore = quiet();
    try {
      const { server, send } = await guardedServer(
        Y.mergeUpdates([fuzzBase(), entry]),
      );
      const started = performance.now();
      expect(await send(stacked)).toBe("ok");
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(budget(1000));
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});

describe("honest map traffic", () => {
  it("never needs the repair", () => {
    const server = clientOf(99, fuzzBase());
    let repaired = 0;
    watchMapEntrySplits(server, (removed) => {
      repaired += removed;
    });
    const alice = clientOf(44, fuzzBase());
    const bob = clientOf(55, fuzzBase());
    // Undo keeps deleted items with their content, so Alice's consecutive
    // sets of one key merge into one deleted item longer than 1.
    const undo = new Y.UndoManager(alice.getXmlFragment("default"), {
      captureTimeout: 0,
    });
    const heading = (doc: Y.Doc) =>
      doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const sent: Uint8Array[] = [];
    const exchange = (from: Y.Doc, change: () => void) => {
      const update = captured(from, change);
      sent.push(update);
      Y.applyUpdate(server, update);
      for (const peer of [alice, bob])
        if (peer !== from) Y.applyUpdate(peer, update);
    };
    for (const level of [2, 3, 4])
      exchange(alice, () =>
        heading(alice).setAttribute("level", level as never),
      );
    exchange(bob, () => heading(bob).setAttribute("level", 5 as never));
    exchange(alice, () => undo.undo());
    exchange(alice, () => undo.redo());
    exchange(bob, () => bob.getMap("comments").set("k", "bob"));
    exchange(alice, () => alice.getMap("comments").delete("k"));
    // Re-sends: everything merged, and Alice's full state with its deletes.
    Y.applyUpdate(server, Y.mergeUpdates(sent));
    Y.applyUpdate(server, Y.encodeStateAsUpdate(alice));
    // Alice deletes the heading with its attribute history.
    exchange(alice, () => alice.getXmlFragment("default").delete(0, 1));
    expect(repaired).toBe(0);
    expect(fragment(server)).toBe(fragment(alice));
    expect(fragment(bob)).toBe(fragment(alice));
  });
});
