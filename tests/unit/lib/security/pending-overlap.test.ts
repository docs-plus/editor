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
 * The guard refuses an update rewriting clocks the server holds, integrated
 * or pending, with another placement (or, pending, other content). Re-sends
 * of honest clients repeat the same item chain and pass.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import { yDocToProseMirror } from "@/lib/headless/headless-schema";
import { DocumentGuard } from "@/lib/security/hocus-document-guard";
import { hasConflictingOverlap } from "@/lib/security/update-overlap";
import {
  compareFreshClient,
  emptyFuzzStats,
  FUZZ_DOCUMENT,
  fuzzBase,
  runOverlapEpisode,
  syncFrame,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

const ATTACKER = 7101;
const NOBODY = 7102;

async function guardedServer(state: Uint8Array = fuzzBase()) {
  const server = new Y.Doc();
  server.clientID = 99;
  Y.applyUpdate(server, state);
  const guard = new DocumentGuard({
    maxDocumentBytes: () => 1e9,
    maxAwarenessStateBytes: 4096,
  });
  await guard.afterLoadDocument({
    document: server,
    documentName: FUZZ_DOCUMENT,
  } as never);
  /** Sends `update` as one connection would: "ok" or the close reason. */
  const send = async (update: Uint8Array, origin?: unknown) => {
    try {
      await guard.beforeHandleMessage({
        documentName: FUZZ_DOCUMENT,
        update: syncFrame(FUZZ_DOCUMENT, update),
        requestHeaders: new Headers(),
        document: server,
        connection: {},
      } as never);
    } catch (error) {
      return (error as { reason?: string }).reason ?? String(error);
    }
    Y.applyUpdate(server, update, origin);
    return "ok";
  };
  return { server, send };
}

const quiet = () => {
  const spies = [
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(console, "info").mockImplementation(() => {}),
  ];
  return () => {
    for (const spy of spies) spy.mockRestore();
  };
};

/** A: clocks 0-1 under a parent nobody sends (pending forever). */
const pendingForever = (
  content: Parameters<typeof encodeUpdate>[0][0]["structs"][0],
) => encodeUpdate([{ client: ATTACKER, clock: 0, structs: [content] }]);

describe("updates overlapping pending structs", () => {
  it("refuses loose text for fresh clients, in either order", async () => {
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
      for (const [first, second] of [
        [A, B],
        [B, A],
      ]) {
        const { server, send } = await guardedServer();
        expect(await send(first)).toBe("ok");
        expect(await send(second)).toBe("schema_rejected");
        expect(compareFreshClient(server)).toBe("same");
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
        expect(() => yDocToProseMirror(fresh)).not.toThrow();
      }
    } finally {
      restore();
    }
  });

  it("refuses a value landing at another person's map key", async () => {
    const restore = quiet();
    try {
      for (const order of ["pending first", "pending second"]) {
        const { server, send } = await guardedServer();
        const live = server.getMap("comments")._map.get("k") as Y.Item;
        const A = pendingForever({
          kind: "item",
          parent: { client: NOBODY, clock: 3 },
          parentSub: "x",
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
        expect(await send(second)).toBe("schema_rejected");
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
        expect(fresh.getMap("comments").get("k")).toBe("alice");
        expect(compareFreshClient(server)).toBe("same");
      }
    } finally {
      restore();
    }
  });

  it("refuses an item over a collected clock, even a full repeat", async () => {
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
      expect(await send(repeat)).toBe("schema_rejected");
      expect(compareFreshClient(server)).toBe("same");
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
    ] as const)
      expect(stats.checks[check]).toBe(0);
    // The fuzz reaches the cases it is for.
    expect(stats.pendingSteps).toBeGreaterThan(5000);
    expect(stats.accepted).toBeGreaterThan(5000);
    expect(stats.refused).toBeGreaterThan(3000);
  }, 60_000);
});
