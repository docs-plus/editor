/**
 * The server's sync step 2 leaves its pending structs out (#399 review):
 * a client never holds a struct the server still waits on, so it can't
 * integrate one before the server decides what releasing it means.
 */
import { describe, expect, it } from "bun:test";

import { Hocuspocus } from "@hocuspocus/server";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { markGuardCollected } from "@/lib/security/collected-plants";
import {
  ClockRuns,
  collectPendingEntries,
  rewritePendingStructs,
} from "@/lib/security/map-entry-shape";
import {
  encodeStateWithoutPending,
  withoutPendingStructs,
  withoutPendingSyncStep2,
} from "@/lib/security/sync-step2-pending";
import {
  clientOf,
  fuzzBase,
  paragraphText,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

/** A struct pending on client 55's next clock, and a pending delete. */
const PLANTED = encodeUpdate(
  [
    {
      client: 900,
      clock: 0,
      structs: [
        {
          kind: "item",
          origin: { client: 55, clock: 0 },
          content: { k: "any", vals: ["forged1", "forged2"] },
        },
      ],
    },
  ],
  [{ client: 56, ranges: [[0, 1]] }],
);

/** The `fuzzBase` server, with `PLANTED` pending. */
function serverWithPending(): Y.Doc {
  const server = clientOf(99, fuzzBase());
  Y.applyUpdate(server, PLANTED);
  expect(server.store.pendingStructs).not.toBeNull();
  expect(server.store.pendingDs).not.toBeNull();
  return server;
}

/** A Hocuspocus sync step 2 frame, as `MessageReceiver` writes it. */
function syncStep2Frame(key: string, update: Uint8Array, type = 0) {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, key);
  encoding.writeVarUint(encoder, type);
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

function readSyncStep2(frame: Uint8Array) {
  const decoder = decoding.createDecoder(frame);
  const key = decoding.readVarString(decoder);
  const type = decoding.readVarUint(decoder);
  const step = decoding.readVarUint(decoder);
  return { key, type, step, update: decoding.readVarUint8Array(decoder) };
}

describe("encodeStateWithoutPending", () => {
  it("sends only what is integrated, and keeps the store", () => {
    const server = serverWithPending();
    const pending = server.store.pendingStructs;
    const pendingDs = server.store.pendingDs;
    expect(pendingDs).not.toBeNull();
    const fresh = clientOf(98, encodeStateWithoutPending(server));
    expect(fresh.store.pendingStructs).toBeNull();
    // Pending deletes too (#413): a client's copy would outlive the
    // server's trim, and the server broadcasts every delete it applies.
    expect(fresh.store.pendingDs).toBeNull();
    expect(server.store.pendingDs).toBe(pendingDs);
    expect(fresh.getXmlFragment("default").toString()).toBe(
      server.getXmlFragment("default").toString(),
    );
    expect(server.store.pendingStructs).toBe(pending);
    // Yjs's own encoding still holds them (the stored state needs them).
    expect(
      clientOf(97, Y.encodeStateAsUpdate(server)).store.pendingStructs,
    ).not.toBeNull();
  });
});

describe("withoutPendingStructs", () => {
  const documents = (server: Y.Doc) => (name: string) =>
    name === "doc" ? server : undefined;

  it("answers each state vector with the integrated structs it lacks", () => {
    const server = serverWithPending();
    const behind = clientOf(44, fuzzBase());
    const bob = clientOf(45, Y.encodeStateAsUpdate(server));
    // The server moves on after both synced once.
    const editor = clientOf(46, encodeStateWithoutPending(server));
    paragraphText(editor).insert(0, "new ");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(editor));
    for (const client of [new Y.Doc(), behind, bob]) {
      const sv = Y.encodeStateVector(client);
      const sent = syncStep2Frame("doc", Y.encodeStateAsUpdate(server, sv));
      const { key, type, step, update } = readSyncStep2(
        withoutPendingStructs(sent, documents(server)),
      );
      expect([key, type, step]).toEqual(["doc", 0, 1]);
      expect(update).toEqual(encodeStateWithoutPending(server, sv));
      const synced = clientOf(47, Y.encodeStateAsUpdate(client));
      Y.applyUpdate(synced, update);
      expect(paragraphText(synced).toString()).toBe("new some text");
      expect(synced.store.pendingStructs === null).toBe(client !== bob);
    }
  });

  it("keeps a session key and a sync reply's type", () => {
    const server = serverWithPending();
    const sent = syncStep2Frame(
      "doc\0session",
      Y.encodeStateAsUpdate(server),
      4,
    );
    const { key, type, update } = readSyncStep2(
      withoutPendingStructs(sent, documents(server)),
    );
    expect([key, type]).toEqual(["doc\0session", 4]);
    expect(clientOf(48, update).store.pendingStructs).toBeNull();
  });

  for (const [how, rewrite] of [
    [
      "cut",
      (doc: Y.Doc) =>
        rewritePendingStructs(doc, new Map([[900, 0]]), new ClockRuns()),
    ],
    [
      "collected",
      (doc: Y.Doc) => {
        collectPendingEntries(doc, new Map([[900, 2]]));
        // Client 55's next update releases the pending copy, a duplicate.
        const writer = clientOf(55, fuzzBase());
        paragraphText(writer).insert(0, "w");
        Y.applyUpdate(
          doc,
          Y.encodeStateAsUpdate(writer, Y.encodeStateVector(doc)),
        );
      },
    ],
  ] as const)
    it(`encodes a frame again when the guard ${how} its pending structs after it was encoded`, () => {
      // Hocuspocus encodes sync step 2 one `await` before sending it: the
      // guard can take the planted struct out in between, leaving no
      // pending structs to notice at send time.
      const server = serverWithPending();
      const sent = syncStep2Frame("doc", Y.encodeStateAsUpdate(server));
      rewrite(server);
      expect(server.store.pendingStructs).toBeNull();
      const { update } = readSyncStep2(
        withoutPendingStructs(sent, documents(server)),
      );
      // A client synced from it, then fed the server's state, holds the
      // server's document: an unstripped frame's planted item would land.
      const synced = clientOf(48, update);
      Y.applyUpdate(synced, encodeStateWithoutPending(server));
      expect(Y.encodeStateAsUpdate(synced)).toEqual(
        encodeStateWithoutPending(server),
      );
      const planted = Y.decodeUpdate(update).structs.filter(
        (struct) => struct.id.client === 900,
      );
      expect(planted.every((struct) => struct instanceof Y.GC)).toBe(true);
      // Cut: nothing of it; collected: a GC of its two clocks.
      expect(planted.reduce((sum, struct) => sum + struct.length, 0)).toBe(
        how === "cut" ? 0 : 2,
      );
      expect(clientOf(49, update).store.pendingStructs).toBeNull();
    });

  it("leaves collected structs but the guard's out of its delete set (#421)", () => {
    const server = clientOf(99, fuzzBase());
    // Bob typed offline; someone wrote his next clock as collected.
    const bob = clientOf(45, fuzzBase());
    paragraphText(bob).insert(0, "Hi ");
    const plant = encodeUpdate([
      { client: 45, clock: 0, structs: [{ kind: "gc", len: 1 }] },
      { client: 46, clock: 0, structs: [{ kind: "gc", len: 2 }] },
    ]);
    Y.applyUpdate(server, plant);
    // The guard collected client 46's clocks itself (a forged map entry).
    markGuardCollected(server, 46, 0, 2);
    const sv = Y.encodeStateVector(bob);
    const sent = syncStep2Frame("doc", Y.encodeStateAsUpdate(server, sv));
    // Yjs's own answer deletes his "H".
    const plain = clientOf(45, Y.encodeStateAsUpdate(bob));
    Y.applyUpdate(plain, readSyncStep2(sent).update);
    expect(paragraphText(plain).toString()).toBe("i some text");
    const { update } = readSyncStep2(
      withoutPendingStructs(sent, documents(server)),
    );
    expect(Y.decodeUpdate(update).ds.clients.has(45)).toBe(false);
    expect(Y.decodeUpdate(update).ds.clients.get(46)).toEqual([
      expect.objectContaining({ clock: 0, len: 2 }),
    ]);
    Y.applyUpdate(bob, update);
    expect(paragraphText(bob).toString()).toBe("Hi some text");
    // The store is as it was: the plant still counts as deleted.
    expect(
      Y.decodeUpdate(Y.encodeStateAsUpdate(server)).ds.clients.has(45),
    ).toBe(true);
  });

  it("passes every other frame through as it is", () => {
    const server = serverWithPending();
    const clean = clientOf(99, fuzzBase());
    const update = Y.encodeStateAsUpdate(server);
    const frames = [
      // Another document, one without pending structs, an update, a
      // sync step 1, awareness, and bytes that don't decode.
      syncStep2Frame("other", update),
      syncStep2Frame("clean", Y.encodeStateAsUpdate(clean)),
      (() => {
        const encoder = encoding.createEncoder();
        encoding.writeVarString(encoder, "doc");
        encoding.writeVarUint(encoder, 0);
        encoding.writeVarUint(encoder, 2);
        encoding.writeVarUint8Array(encoder, update);
        return encoding.toUint8Array(encoder);
      })(),
      (() => {
        const encoder = encoding.createEncoder();
        encoding.writeVarString(encoder, "doc");
        encoding.writeVarUint(encoder, 0);
        encoding.writeVarUint(encoder, 0);
        encoding.writeVarUint8Array(encoder, Y.encodeStateVector(server));
        return encoding.toUint8Array(encoder);
      })(),
      syncStep2Frame("doc", update, 1),
      new Uint8Array([0xff, 0xff]),
    ];
    const documentOf = (name: string) =>
      name === "doc" ? server : name === "clean" ? clean : undefined;
    for (const frame of frames)
      expect(withoutPendingStructs(frame, documentOf)).toBe(frame);
  });
});

describe("withoutPendingSyncStep2 under Hocuspocus", () => {
  it("leaves pending structs out of the sync step 2 Hocuspocus sends", async () => {
    const hocuspocus = new Hocuspocus({
      quiet: true,
      async onLoadDocument({ document }) {
        Y.applyUpdate(document, fuzzBase());
        Y.applyUpdate(document, PLANTED);
      },
    });
    const sent: Uint8Array[] = [];
    const socket = withoutPendingSyncStep2(
      {
        send: (data) => sent.push(data),
        close: () => {},
        readyState: 1,
      },
      (name) => hocuspocus.documents.get(name),
    );
    const connection = hocuspocus.handleConnection(
      socket,
      new Request("http://localhost/"),
    );
    const frame = (write: (encoder: encoding.Encoder) => void) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, "doc");
      write(encoder);
      return encoding.toUint8Array(encoder);
    };
    connection.handleMessage(
      frame((encoder) => {
        encoding.writeVarUint(encoder, 2); // Auth
        encoding.writeVarUint(encoder, 0); // a token
        encoding.writeVarString(encoder, "");
      }),
    );
    connection.handleMessage(
      frame((encoder) => {
        encoding.writeVarUint(encoder, 0); // Sync
        encoding.writeVarUint(encoder, 0); // step 1
        encoding.writeVarUint8Array(encoder, Y.encodeStateVector(new Y.Doc()));
      }),
    );
    const step2 = async () => {
      for (let i = 0; i < 100; i++) {
        for (const data of sent) {
          const decoder = decoding.createDecoder(data);
          decoding.readVarString(decoder);
          if (
            decoding.readVarUint(decoder) === 0 &&
            decoding.readVarUint(decoder) === 1
          )
            return decoding.readVarUint8Array(decoder);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("no sync step 2");
    };
    try {
      const update = await step2();
      const document = hocuspocus.documents.get("doc") as Y.Doc;
      expect(document.store.pendingStructs).not.toBeNull();
      const client = clientOf(49, update);
      expect(client.store.pendingStructs).toBeNull();
      expect(client.getXmlFragment("default").toString()).toBe(
        document.getXmlFragment("default").toString(),
      );
    } finally {
      hocuspocus.closeConnections();
    }
  });
});
