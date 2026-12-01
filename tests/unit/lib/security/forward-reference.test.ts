/**
 * Production hotfix: one 24-byte update bricked any document. It re-sends a
 * client's last struct with an unknown right origin (Yjs holds it pending
 * though it's a duplicate), then a struct whose origin is the same
 * client's FUTURE clock (Yjs's getMissing never checks same-client ids).
 * encodeStateAsUpdate stored the pending structs, and every reload and
 * fresh client's sync step 2 then threw. The guard refuses any item that
 * references its own client's clock at or after its own.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import {
  DocumentGuard,
  findDisallowedSchemaNames,
  referencesOwnFuture,
  SCHEMA_REJECTED,
} from "@/lib/security/hocus-document-guard";

/** The repro: C:s-1 again (unknown right origin), then C:s after C:s+5. */
function poison(client: number, state: number): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1); // one client block
  encoding.writeVarUint(encoder, 2); // two structs
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, state - 1);
  encoding.writeUint8(encoder, 4 | 0x40); // string, right origin
  encoding.writeVarUint(encoder, 4242);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarString(encoder, "x");
  encoding.writeUint8(encoder, 4 | 0x80); // string, origin
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, state + 5);
  encoding.writeVarString(encoder, "y");
  encoding.writeVarUint(encoder, 0); // empty delete set
  return encoding.toUint8Array(encoder);
}

function frame(name: string, update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, name);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarUint(encoder, 2);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

const loads = (state: Uint8Array) => {
  try {
    Y.applyUpdate(new Y.Doc(), state);
    return true;
  } catch {
    return false;
  }
};

const KINDS: [string, (doc: Y.Doc) => void][] = [
  [
    "playground",
    (doc) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("hello")]);
      doc.getXmlFragment("default").insert(0, [paragraph]);
    },
  ],
  [
    "global-tabs",
    (doc) => {
      doc.getArray("tabs").push([{ id: "playground", title: "Playground" }]);
      doc.getMap("meta").set("seeded", true);
    },
  ],
  [
    "some-regular-doc",
    (doc) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("hello")]);
      doc.getXmlFragment("default").insert(0, [paragraph]);
    },
  ],
  [
    "share:0b0e0f6a-8c1d-4e2f-9a3b-4c5d6e7f8a9b",
    (doc) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("shared")]);
      doc.getXmlFragment("default").insert(0, [paragraph]);
    },
  ],
];

describe("the 24-byte brick (forward references to the item's own client)", () => {
  for (const [name, seed] of KINDS)
    it(`refuses it for ${name}, and the stored state still loads`, async () => {
      const doc = new Y.Doc();
      seed(doc);
      // The poisoned update proves the state would not load if applied.
      const probe = new Y.Doc();
      Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(
        probe,
        poison(doc.clientID, Y.getState(doc.store, doc.clientID)),
      );
      expect(loads(Y.encodeStateAsUpdate(probe))).toBe(false);

      const guard = new DocumentGuard({
        maxDocumentBytes: () => 1e9,
        maxAwarenessStateBytes: 4096,
      });
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await guard.afterLoadDocument({
          document: doc,
          documentName: name,
        } as unknown as Parameters<DocumentGuard["afterLoadDocument"]>[0]);
        const update = poison(
          doc.clientID,
          Y.getState(doc.store, doc.clientID),
        );
        // 24 bytes at most (the client id's varint varies).
        expect(update.byteLength <= 24).toBe(true);
        await expect(
          guard.beforeHandleMessage({
            documentName: name,
            update: frame(name, update),
            requestHeaders: new Headers(),
            document: doc,
          } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]),
        ).rejects.toEqual(SCHEMA_REJECTED);
        expect(JSON.parse(String(warn.mock.calls.at(-1)?.[0]))).toMatchObject({
          event: "ws_unknown_schema_name",
          // Its first struct also re-sends an integrated clock elsewhere
          // (an overlap): the schema refusal comes first and stops sync.
          names: ["#forward-reference"],
        });
      } finally {
        warn.mockRestore();
      }
      expect(loads(Y.encodeStateAsUpdate(doc))).toBe(true);
      expect(
        loads(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(new Y.Doc()))),
      ).toBe(true);
    });

  it("checks origin, right origin and parent against the item's own client", () => {
    const at = (client: number, clock: number) => Y.createID(client, clock);
    const item = (
      fields: Partial<Record<"origin" | "rightOrigin", Y.ID>> & {
        parent?: Y.ID | string;
      },
    ) =>
      new Y.Item(
        at(7, 10),
        null,
        fields.origin ?? null,
        null,
        fields.rightOrigin ?? null,
        (fields.parent ?? "default") as never,
        null,
        new Y.ContentString("x"),
      );
    expect(referencesOwnFuture(item({ origin: at(7, 10) }))).toBe(true);
    expect(referencesOwnFuture(item({ origin: at(7, 15) }))).toBe(true);
    expect(referencesOwnFuture(item({ rightOrigin: at(7, 11) }))).toBe(true);
    expect(referencesOwnFuture(item({ parent: at(7, 12) }))).toBe(true);
    // The past of its own client, or any clock of another client: fine.
    expect(referencesOwnFuture(item({ origin: at(7, 9) }))).toBe(false);
    expect(referencesOwnFuture(item({ rightOrigin: at(7, 3) }))).toBe(false);
    expect(referencesOwnFuture(item({ origin: at(8, 99) }))).toBe(false);
    expect(referencesOwnFuture(item({ parent: at(8, 99) }))).toBe(false);
    expect(referencesOwnFuture(item({}))).toBe(false);
  });

  it("passes honest traffic: typing, formatting, blocks and offline edits", () => {
    const server = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("hello")]);
    server.getXmlFragment("default").insert(0, [paragraph]);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const fragment = client.getXmlFragment("default");
    const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const updates: Uint8Array[] = [];
    client.on("update", (update: Uint8Array) => updates.push(update));
    // Live edits, each its own update.
    for (let n = 0; n < 50; n++) text.insert(text.length, "x");
    text.format(0, 3, { bold: true });
    text.delete(1, 2);
    const block = new Y.XmlElement("heading");
    block.setAttribute("level", "2");
    block.insert(0, [new Y.XmlText("Next")]);
    fragment.insert(1, [block]);
    block.setAttribute("level", "3");
    // Offline: a lost block, then typing in it sent before the step 2.
    const lost = Y.encodeStateVector(client);
    const offline = new Y.XmlElement("paragraph");
    offline.insert(0, [new Y.XmlText("offline")]);
    fragment.insert(2, [offline]);
    const sinceLost = Y.encodeStateVector(client);
    (offline.get(0) as Y.XmlText).insert(7, " more");
    updates.push(Y.encodeStateAsUpdate(client, sinceLost));
    // The step 2, and the whole state at once.
    updates.push(Y.encodeStateAsUpdate(client, lost));
    updates.push(Y.encodeStateAsUpdate(client));
    updates.push(Y.mergeUpdates(updates));
    for (const update of updates)
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
  });
});
