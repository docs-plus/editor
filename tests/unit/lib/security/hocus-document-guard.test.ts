import { describe, expect, it, spyOn } from "bun:test";

import { Document } from "@hocuspocus/server";
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as encoding from "lib0/encoding";
import {
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { generatePlaygroundContent } from "@/components/document-editor/playground-scenarios";
import {
  addsNoItems,
  DOCUMENT_TOO_LARGE,
  DocumentGuard,
  findDisallowedSchemaNames,
  isDocumentUpdateFrame,
  SCHEMA_REJECTED,
  SERVER_BUSY,
} from "@/lib/security/hocus-document-guard";
import { OPERATOR_CONTEXT } from "@/lib/security/operator-context";
import deeplyNested from "@/tests/fixtures/deeply-nested.json";
import emptyDoc from "@/tests/fixtures/empty-document.json";
import mixedContent from "@/tests/fixtures/mixed-content.json";
import realWorld from "@/tests/fixtures/real-world-complex.json";
import titleOnly from "@/tests/fixtures/title-only.json";
import wide from "@/tests/fixtures/wide-document.json";
import { getEditorSchema } from "@/tests/helpers/editor-schema";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

/** Hocuspocus frame: varString document name, varUint fields, payload. */
function frame(name: string, ...varUints: number[]): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  return Uint8Array.from([nameBytes.length, ...nameBytes, ...varUints]);
}

/** Sync frame carrying a Yjs update of `updateBytes` bytes. */
function syncFrame(syncType: number, updateBytes: number): Uint8Array {
  return Uint8Array.from([
    ...frame("doc", 0, syncType, updateBytes),
    ...new Uint8Array(updateBytes),
  ]);
}

describe("isDocumentUpdateFrame (A04-2)", () => {
  it("counts sync step 2 and update frames that carry content", () => {
    expect(isDocumentUpdateFrame(syncFrame(1, 40))).toBe(true);
    expect(isDocumentUpdateFrame(syncFrame(2, 40))).toBe(true);
    expect(isDocumentUpdateFrame(syncFrame(2, 300))).toBe(true);
  });

  it("ignores the empty step 2 every client sends on connect", () => {
    expect(isDocumentUpdateFrame(syncFrame(1, 2))).toBe(false);
    expect(isDocumentUpdateFrame(syncFrame(2, 2))).toBe(false);
  });

  it("ignores step 1, awareness, auth and malformed frames", () => {
    expect(isDocumentUpdateFrame(syncFrame(0, 40))).toBe(false);
    expect(isDocumentUpdateFrame(frame("doc", 1))).toBe(false);
    expect(isDocumentUpdateFrame(frame("doc", 2))).toBe(false);
    expect(isDocumentUpdateFrame(new Uint8Array())).toBe(false);
    expect(isDocumentUpdateFrame(Uint8Array.from([200]))).toBe(false);
  });
});

describe("addsNoItems (delete-only updates at the cap)", () => {
  function docWithText(text: string): Y.Doc {
    const doc = new Y.Doc();
    doc.getText("t").insert(0, text);
    return doc;
  }

  it("allows a deletion so a document at its cap can be trimmed", () => {
    const server = docWithText("hello world");
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const before = Y.encodeStateVector(client);
    client.getText("t").delete(0, 5);
    const deletion = Y.encodeStateAsUpdate(client, before);
    expect(addsNoItems(deletion, server)).toBe(true);
  });

  it("allows a resend of content the server already has", () => {
    const server = docWithText("same");
    expect(addsNoItems(Y.encodeStateAsUpdate(server), server)).toBe(true);
  });

  it("refuses an update that inserts content", () => {
    const server = docWithText("hello");
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const before = Y.encodeStateVector(client);
    client.getText("t").insert(5, "!");
    expect(addsNoItems(Y.encodeStateAsUpdate(client, before), server)).toBe(
      false,
    );
  });

  it("treats garbage as growth (fails closed)", () => {
    expect(addsNoItems(Uint8Array.from([9, 9, 9]), new Y.Doc())).toBe(false);
  });
});

describe("findDisallowedSchemaNames (B2)", () => {
  const schema = getEditorSchema();
  const FIXTURES = [
    deeplyNested,
    emptyDoc,
    mixedContent,
    realWorld,
    titleOnly,
    wide,
  ] as JSONContent[];
  const toUpdate = (json: JSONContent) =>
    Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, json, "default"));

  /** An update with the given elements, then a paragraph formatted with each key. */
  function craft(elements: string[], formatKeys: string[]): Uint8Array {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    for (const name of elements) fragment.push([new Y.XmlElement(name)]);
    if (formatKeys.length > 0) {
      const paragraph = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      fragment.push([paragraph]);
      paragraph.push([text]);
      text.insert(0, "x");
      for (const key of formatKeys) text.format(0, 1, { [key]: true });
    }
    return Y.encodeStateAsUpdate(doc);
  }

  it("passes every fixture and the playground (allowlist drift guard)", () => {
    for (const json of [...FIXTURES, generatePlaygroundContent()]) {
      expect(findDisallowedSchemaNames(toUpdate(json))).toEqual([]);
    }
  });

  it("allows legacy and hashed mark keys", () => {
    const keys = ["link", "code", "hyperlink--abcd1234"];
    expect(findDisallowedSchemaNames(craft([], keys))).toEqual([]);
  });

  it("allows the smart toolbar marks now that their server half ships", () => {
    expect(
      findDisallowedSchemaNames(craft([], ["textColor", "fontSize--abcd1234"])),
    ).toEqual([]);
    // Unknown names are still refused at ingress.
    expect(findDisallowedSchemaNames(craft([], ["zzz"]))).toEqual(["zzz"]);
  });

  it("refuses, in a share, names its schema floor doesn't know (P4.6)", () => {
    const marks = craft(["paragraph"], ["textColor", "fontSize--abcd1234"]);
    expect(findDisallowedSchemaNames(marks, 3, undefined, 1)).toEqual([
      "textColor",
      "fontSize",
    ]);
    expect(findDisallowedSchemaNames(marks, 3, undefined, 2)).toEqual([]);
    // The floor never lets in a name the schema doesn't know.
    expect(
      findDisallowedSchemaNames(craft([], ["zzz"]), 3, undefined, 99),
    ).toEqual(["zzz"]);
  });

  describe("content directly in the editor fragment (I4)", () => {
    /** A server document holding a title, and a client synced to it. */
    function serverAndClient() {
      const server = prosemirrorJSONToYDoc(
        schema,
        titleOnly as JSONContent,
        "default",
      );
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      return { server, client, fragment: client.getXmlFragment("default") };
    }
    const changes = (client: Y.Doc, edit: () => void) => {
      const before = Y.encodeStateVector(client);
      edit();
      return Y.encodeStateAsUpdate(client, before);
    };

    it("refuses top-level text in a fresh fragment", () => {
      const doc = new Y.Doc();
      doc.getXmlFragment("default").insert(0, [new Y.XmlText("x")]);
      expect(findDisallowedSchemaNames(Y.encodeStateAsUpdate(doc))).toEqual([
        "#text",
      ]);
    });

    it("refuses top-level text placed after an existing block", () => {
      const { server, client, fragment } = serverAndClient();
      const update = changes(client, () =>
        fragment.insert(1, [new Y.XmlText("x")]),
      );
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual(["#text"]);
    });

    it("refuses top-level text placed before an existing block", () => {
      const { server, client, fragment } = serverAndClient();
      const update = changes(client, () =>
        fragment.insert(0, [new Y.XmlText("x")]),
      );
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual(["#text"]);
    });

    it("refuses top-level text chained after a new block in one update", () => {
      const { server, client, fragment } = serverAndClient();
      const update = changes(client, () => {
        fragment.insert(1, [new Y.XmlElement("paragraph")]);
        fragment.insert(2, [new Y.XmlText("x")]);
      });
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual(["#text"]);
    });

    it("allows content whose position it cannot resolve yet", () => {
      const { server, client, fragment } = serverAndClient();
      // The paragraph has not reached the server: Yjs holds the text pending,
      // and the server sweep deletes it if it lands in the fragment.
      changes(client, () =>
        fragment.insert(1, [new Y.XmlElement("paragraph")]),
      );
      const update = changes(client, () =>
        fragment.insert(2, [new Y.XmlText("x")]),
      );
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
    });

    /** A client restored from a device copy holding edits the server lacks. */
    function resumedFromDeviceCopy(
      offlineEdit: (fragment: Y.XmlFragment) => void,
    ) {
      const { server, client, fragment } = serverAndClient();
      offlineEdit(fragment);
      const resumed = new Y.Doc();
      Y.applyUpdate(resumed, Y.encodeStateAsUpdate(client));
      return { server, resumed, fragment: resumed.getXmlFragment("default") };
    }
    const textOf = (fragment: Y.XmlFragment, index: number) =>
      (fragment.get(index) as Y.XmlElement).get(0) as Y.XmlText;

    it("allows a keystroke after offline text, before the sync", () => {
      const { server, resumed, fragment } = resumedFromDeviceCopy((offline) =>
        textOf(offline, 0).insert(textOf(offline, 0).length, " offline words"),
      );
      const update = changes(resumed, () => {
        const text = textOf(fragment, 0);
        text.insert(text.length, "!");
      });
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
    });

    it("allows a keystroke in a paragraph created offline", () => {
      const { server, resumed, fragment } = resumedFromDeviceCopy((offline) => {
        const paragraph = new Y.XmlElement("paragraph");
        offline.insert(1, [paragraph]);
        const text = new Y.XmlText();
        paragraph.insert(0, [text]);
        text.insert(0, "offline paragraph");
      });
      const update = changes(resumed, () => {
        const text = textOf(fragment, 1);
        text.insert(text.length, "?");
      });
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
    });

    it("allows a tab list update whose origin is not on the server yet", () => {
      const server = new Y.Doc();
      server.getArray("tabs").insert(0, [{ id: "playground" }]);
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const tabs = client.getArray("tabs");
      // The first push is still queued when the provider drops its queue.
      changes(client, () => tabs.push([{ id: "unsent" }]));
      const update = changes(client, () => tabs.push([{ id: "next" }]));
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
    });

    it("resolves a long chain of blocks in linear time", () => {
      // ~1.2 MB, under the size cap: quadratic took ~550 ms here, linear ~30.
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      const blocks = Array.from(
        { length: 100_000 },
        () => new Y.XmlElement("paragraph"),
      );
      fragment.insert(0, blocks);
      fragment.insert(blocks.length, [new Y.XmlText("x")]);
      const update = Y.encodeStateAsUpdate(doc);
      expect(findDisallowedSchemaNames(update)).toEqual(["#text"]);
      const limit = budget(150);
      const elapsed = fastestOf(() => {
        const started = performance.now();
        findDisallowedSchemaNames(update);
        return performance.now() - started;
      }, limit);
      expect(elapsed).toBeLessThan(limit);
    });

    it("allows typing, blocks and other root types", () => {
      const { server, client, fragment } = serverAndClient();
      const update = changes(client, () => {
        const paragraph = new Y.XmlElement("paragraph");
        fragment.insert(1, [paragraph]);
        const text = new Y.XmlText();
        paragraph.insert(0, [text]);
        text.insert(0, "hello");
        ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(
          0,
          "typed ",
        );
        client.getArray("tabs").insert(0, ["not the editor"]);
      });
      expect(findDisallowedSchemaNames(update, 3, server)).toEqual([]);
    });
  });

  it("names unknown elements and marks", () => {
    expect(findDisallowedSchemaNames(craft(["zzz"], []))).toEqual(["zzz"]);
    // Text is a Y.XmlText; an element named `text` is never honest (#450).
    expect(findDisallowedSchemaNames(craft(["text"], []))).toEqual(["text"]);
    expect(findDisallowedSchemaNames(craft([], ["zzz--abcd1234"]))).toEqual([
      "zzz",
    ]);
  });

  it("truncates names and honors the limit", () => {
    const long = "a".repeat(100);
    expect(findDisallowedSchemaNames(craft([long], []))).toEqual([
      "a".repeat(40),
    ]);
    expect(
      findDisallowedSchemaNames(craft(["a", "b", "c", "d", "e"], []), 3),
    ).toHaveLength(3);
  });

  it("fails closed on bytes it cannot decode", () => {
    expect(
      findDisallowedSchemaNames(Uint8Array.from([255, 255, 255])),
    ).toBeNull();
  });

  function payloadFor(name: string, update: Uint8Array) {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, name);
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, 2);
    encoding.writeVarUint8Array(encoder, update);
    return {
      documentName: name,
      update: encoding.toUint8Array(encoder),
      requestHeaders: new Headers(),
      document: new Y.Doc(),
    } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0];
  }

  it("closes with schema_rejected and logs ws_unknown_schema_name", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const guard = new DocumentGuard({
        maxDocumentBytes: () => 1e9,
        maxAwarenessStateBytes: 4096,
      });
      await expect(
        guard.beforeHandleMessage(payloadFor("doc", craft(["zzz"], []))),
      ).rejects.toEqual(SCHEMA_REJECTED);
      const logged = warn.mock.calls.map(String).join();
      expect(logged).toContain("ws_unknown_schema_name");
      expect(logged).not.toContain("ws_guardrail_rejected");
    } finally {
      warn.mockRestore();
    }
  });

  it("holds share documents to the share floor, which knows today's names (P4.6)", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const guard = new DocumentGuard({
        maxDocumentBytes: () => 1e9,
        maxAwarenessStateBytes: 4096,
      });
      const share = "share:7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";
      await expect(
        guard.beforeHandleMessage(
          payloadFor(share, craft(["paragraph"], ["textColor", "fontSize"])),
        ),
      ).resolves.toBeUndefined();
      await expect(
        guard.beforeHandleMessage(payloadFor(share, craft(["zzz"], []))),
      ).rejects.toEqual(SCHEMA_REJECTED);
    } finally {
      warn.mockRestore();
    }
  });

  it("lets valid updates through", async () => {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
    });
    await expect(
      guard.beforeHandleMessage(
        payloadFor("doc", toUpdate(mixedContent as JSONContent)),
      ),
    ).resolves.toBeUndefined();
  });

  describe("frame decoding matches Hocuspocus (bypass fixes)", () => {
    const unknown = craft(["zzz"], []);

    /** Frame with raw prefix bytes between the name and the payload. */
    function rawFrame(prefix: number[], update: Uint8Array, padLength = false) {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, "doc");
      for (const byte of prefix) encoding.writeUint8(encoder, byte);
      if (padLength) {
        // length varint padded with zero continuation bytes
        const n = update.byteLength;
        for (const byte of [(n & 0x7f) | 0x80, 0x80, 0x80, 0x80, 0x80, 0x00])
          encoding.writeUint8(encoder, byte);
        encoding.writeUint8Array(encoder, update);
      } else {
        encoding.writeVarUint8Array(encoder, update);
      }
      return encoding.toUint8Array(encoder);
    }
    const guardFor = (maxBytes = 1e9) => {
      const guard = new DocumentGuard({
        maxDocumentBytes: () => maxBytes,
        maxAwarenessStateBytes: 4096,
      });
      guard.recordStored("doc", 10);
      return guard;
    };
    const run = (guard: DocumentGuard, frame: Uint8Array) =>
      guard.beforeHandleMessage({
        documentName: "doc",
        update: frame,
        requestHeaders: new Headers(),
        document: new Y.Doc(),
      } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);

    it("rejects an unknown name in a SyncReply (type 4) frame", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(
          run(guardFor(), rawFrame([4, 2], unknown)),
        ).rejects.toEqual(SCHEMA_REJECTED);
        const event = JSON.parse(String(warn.mock.calls[0]?.[0]));
        expect(event).toMatchObject({
          event: "ws_unknown_schema_name",
          documentName: "doc",
          names: ["zzz"],
        });
      } finally {
        warn.mockRestore();
      }
    });

    it("rejects sync step 2 (syncType 1) carrying an unknown name", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(
          run(guardFor(), rawFrame([0, 1], unknown)),
        ).rejects.toEqual(SCHEMA_REJECTED);
      } finally {
        warn.mockRestore();
      }
    });

    it("rejects zero-padded varints in the type and length fields", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const paddedType = [0x80, 0x80, 0x80, 0x80, 0x80, 0x00, 2];
        await expect(
          run(guardFor(), rawFrame(paddedType, unknown)),
        ).rejects.toEqual(SCHEMA_REJECTED);
        await expect(
          run(guardFor(), rawFrame([0, 2], unknown, true)),
        ).rejects.toEqual(SCHEMA_REJECTED);
      } finally {
        warn.mockRestore();
      }
    });

    it("fails closed on a truncated sync frame", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const frame = rawFrame([0, 2], unknown);
        await expect(
          run(guardFor(), frame.subarray(0, frame.length - 3)),
        ).rejects.toEqual(SCHEMA_REJECTED);
        expect(String(warn.mock.calls[0]?.[0])).toContain('"names":[]');
      } finally {
        warn.mockRestore();
      }
    });

    it("still size-caps an over-cap update sent as type 4", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(
          run(
            guardFor(20),
            rawFrame([4, 2], toUpdate(mixedContent as JSONContent)),
          ),
        ).rejects.toEqual(DOCUMENT_TOO_LARGE);
      } finally {
        warn.mockRestore();
      }
    });

    it("refuses an over-cap update by size before scanning names (M1)", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(
          run(guardFor(20), rawFrame([0, 2], craft(["zzz"], []))),
        ).rejects.toEqual(DOCUMENT_TOO_LARGE);
      } finally {
        warn.mockRestore();
      }
    });

    it("still scans names under the cap and without a size record", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(
          run(guardFor(), rawFrame([0, 2], unknown)),
        ).rejects.toEqual(SCHEMA_REJECTED);
        const unrecorded = new DocumentGuard({
          maxDocumentBytes: () => 20,
          maxAwarenessStateBytes: 4096,
        });
        await expect(
          run(unrecorded, rawFrame([0, 2], unknown)),
        ).rejects.toEqual(SCHEMA_REJECTED);
      } finally {
        warn.mockRestore();
      }
    });

    it("checks top-level content against the server's document", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const document = prosemirrorJSONToYDoc(
          schema,
          titleOnly as JSONContent,
          "default",
        );
        const client = new Y.Doc();
        Y.applyUpdate(client, Y.encodeStateAsUpdate(document));
        const before = Y.encodeStateVector(client);
        client.getXmlFragment("default").insert(1, [new Y.XmlText("x")]);
        const update = Y.encodeStateAsUpdate(client, before);
        await expect(
          guardFor().beforeHandleMessage({
            documentName: "doc",
            update: rawFrame([0, 2], update),
            requestHeaders: new Headers(),
            document,
          } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]),
        ).rejects.toEqual(SCHEMA_REJECTED);
      } finally {
        warn.mockRestore();
      }
    });

    it("passes a well-formed frame and leaves non-sync types alone", async () => {
      const valid = toUpdate(mixedContent as JSONContent);
      await expect(
        run(guardFor(), rawFrame([0, 2], valid)),
      ).resolves.toBeUndefined();
      await expect(
        run(guardFor(), rawFrame([4, 2], valid)),
      ).resolves.toBeUndefined();
      await expect(
        run(guardFor(), rawFrame([1], unknown)),
      ).resolves.toBeUndefined();
    });
  });
});

describe("awareness ownership (P4.7 review)", () => {
  /** An awareness update from a client with this id and state. */
  function awarenessUpdate(clientId: number, state: Record<string, unknown>) {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    const awareness = new Awareness(doc);
    awareness.setLocalState(state);
    const update = encodeAwarenessUpdate(awareness, [clientId]);
    awareness.destroy();
    return update;
  }

  async function handle(
    guard: DocumentGuard,
    document: Document,
    connection: unknown,
    states: Map<number, Record<string, unknown>>,
    removed: number[] = [],
    documentName = "doc",
  ) {
    const removedClients = new Set(removed);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await guard.beforeHandleAwareness({
        states,
        removedClients,
        documentName,
        requestHeaders: new Headers(),
        document,
        connection,
      } as unknown as Parameters<DocumentGuard["beforeHandleAwareness"]>[0]);
      return { states, removedClients, logged: warn.mock.calls.map(String) };
    } finally {
      warn.mockRestore();
    }
  }

  const guard = () =>
    new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
    });
  /** What Hocuspocus's broadcast needs of a connection. */
  const fakeConnection = (id: string) => ({
    id,
    messageAddress: "doc",
    send: () => undefined,
  });

  it("drops states and removals naming a client id another connection owns", async () => {
    const document = new Document("doc");
    const alice = fakeConnection("alice");
    const mallory = fakeConnection("mallory");
    document.addConnection(alice as never);
    document.addConnection(mallory as never);
    // Alice's client 101 announces itself: Hocuspocus records it as hers.
    document.applyAwarenessUpdate(
      alice as never,
      awarenessUpdate(101, { user: { name: "Alice" } }),
    );
    expect([...document.getClients(alice as never)]).toEqual([101]);

    const result = await handle(
      guard(),
      document,
      mallory,
      new Map([
        [101, { user: { name: "Alice (fake)" }, cursor: null }],
        [202, { user: { name: "Mallory" } }],
      ]),
      [101],
    );
    expect([...result.states.keys()]).toEqual([202]);
    expect([...result.removedClients]).toEqual([]);
    expect(result.logged.join()).toContain("ws_awareness_foreign_client");

    // Alice's own updates (and removal) for her id are untouched.
    const own = await handle(
      guard(),
      document,
      alice,
      new Map([[101, { user: { name: "Alice B" } }]]),
      [101],
    );
    expect([...own.states.keys()]).toEqual([101]);
    expect([...own.removedClients]).toEqual([101]);
    expect(own.logged).toEqual([]);

    // Server-internal writes (no connection) aren't checked.
    const internal = await handle(
      guard(),
      document,
      undefined,
      new Map([[101, { user: { name: "Server" } }]]),
    );
    expect([...internal.states.keys()]).toEqual([101]);
    document.destroy();
  });

  it("drops a foreign removal silently (peers time sleeping users out)", async () => {
    const document = new Document("doc");
    const alice = fakeConnection("alice");
    const bob = fakeConnection("bob");
    document.addConnection(alice as never);
    document.addConnection(bob as never);
    document.applyAwarenessUpdate(
      alice as never,
      awarenessUpdate(101, { user: { name: "Alice" } }),
    );
    // Bob's client timed Alice out (y-protocols' check interval) and says so.
    const result = await handle(guard(), document, bob, new Map(), [101]);
    expect([...result.removedClients]).toEqual([]);
    expect(result.logged).toEqual([]);
    expect(document.awareness.getStates().has(101)).toBe(true);
    document.destroy();
  });

  it("logs dropped states once per document per window", async () => {
    const document = new Document("doc");
    const alice = fakeConnection("alice");
    const mallory = fakeConnection("mallory");
    document.addConnection(alice as never);
    document.addConnection(mallory as never);
    document.applyAwarenessUpdate(
      alice as never,
      awarenessUpdate(101, { user: { name: "Alice" } }),
    );
    let now = 0;
    const windowed = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      sweepLogWindowMs: 60_000,
      now: () => now,
    });
    const fake = () => new Map([[101, { user: { name: "Alice (fake)" } }]]);
    const logged: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await handle(windowed, document, mallory, fake());
      expect(result.states.size).toBe(0);
      logged.push(...result.logged);
    }
    expect(logged).toHaveLength(1);
    now = 60_001;
    const next = await handle(windowed, document, mallory, fake());
    expect(next.logged).toHaveLength(1);
    expect(next.logged[0]).toContain('"held":4');
    document.destroy();
  });

  it("a reconnect overlapping its half-open old connection is freed by the awareness timeout", async () => {
    const document = new Document("doc");
    const old = fakeConnection("old");
    const fresh = fakeConnection("fresh");
    document.addConnection(old as never);
    document.addConnection(fresh as never);
    document.applyAwarenessUpdate(
      old as never,
      awarenessUpdate(7, { user: { name: "Bea" } }),
    );
    // The old connection is still registered and holds the state: Bea's
    // new connection can't speak for id 7 yet.
    const early = await handle(
      guard(),
      document,
      fresh,
      new Map([[7, { user: { name: "Bea" } }]]),
    );
    expect(early.states.size).toBe(0);
    // The server's awareness times the silent state out (the old
    // connection is still open): the id is free.
    removeAwarenessStates(document.awareness, [7], "timeout");
    expect([...document.getClients(old as never)]).toEqual([7]);
    const later = await handle(
      guard(),
      document,
      fresh,
      new Map([[7, { user: { name: "Bea" } }]]),
    );
    expect([...later.states.keys()]).toEqual([7]);
    expect(later.logged).toEqual([]);
    document.destroy();
  });

  it("a client id is free again once its connection is gone", async () => {
    const document = new Document("doc");
    const old = fakeConnection("old");
    const fresh = fakeConnection("fresh");
    document.addConnection(old as never);
    document.addConnection(fresh as never);
    document.applyAwarenessUpdate(
      old as never,
      awarenessUpdate(7, { user: { name: "Bea" } }),
    );
    document.removeConnection(old as never);
    const result = await handle(
      guard(),
      document,
      fresh,
      new Map([[7, { user: { name: "Bea" } }]]),
    );
    expect([...result.states.keys()]).toEqual([7]);
    document.destroy();
  });

  it("only share documents may carry viewer, which the share server sets", async () => {
    const document = new Document("doc");
    const editor = fakeConnection("editor");
    document.addConnection(editor as never);
    const sandbox = await handle(
      guard(),
      document,
      editor,
      new Map([[5, { user: { name: "Ed" }, viewer: true }]]),
    );
    expect(sandbox.states.get(5)).toEqual({ user: { name: "Ed" } });
    // A share document: `share-server.ts` owns the field there.
    const shared = await handle(
      guard(),
      document,
      editor,
      new Map([[5, { user: { name: "Vi" }, viewer: true }]]),
      [],
      "share:abc",
    );
    expect(shared.states.get(5)?.viewer).toBe(true);
    document.destroy();
  });
});

describe("memory budget (HOCUS_MAX_LOADED_DOC_BYTES)", () => {
  const BUDGET = 1000;
  type Guard = DocumentGuard;
  const guardWith = (stored: Record<string, number>, budget = BUDGET) =>
    new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      maxLoadedBytes: budget,
      storedBytes: (name) => stored[name] ?? 0,
    });
  const load = (guard: Guard, documentName: string, document = new Y.Doc()) =>
    guard.onLoadDocument({
      document,
      documentName,
      requestHeaders: new Headers(),
    } as unknown as Parameters<Guard["onLoadDocument"]>[0]);
  const loaded = (guard: Guard, documentName: string, document: Y.Doc) =>
    guard.afterLoadDocument({ document, documentName } as unknown as Parameters<
      Guard["afterLoadDocument"]
    >[0]);
  const unloaded = (guard: Guard, documentName: string) =>
    guard.afterUnloadDocument({ documentName } as Parameters<
      Guard["afterUnloadDocument"]
    >[0]);
  /** A Hocuspocus update frame (sync, update) carrying `update`. */
  const updateFrame = (
    documentName: string,
    update: Uint8Array,
    document: Y.Doc,
  ) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, documentName);
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, 2);
    encoding.writeVarUint8Array(encoder, update);
    return {
      documentName,
      update: encoding.toUint8Array(encoder),
      requestHeaders: new Headers(),
      document,
    } as unknown as Parameters<Guard["beforeHandleMessage"]>[0];
  };
  const paragraph = () =>
    Y.encodeStateAsUpdate(
      prosemirrorJSONToYDoc(
        getEditorSchema(),
        titleOnly as JSONContent,
        "default",
      ),
    );
  const quiet = () => spyOn(console, "warn").mockImplementation(() => {});

  it("holds a loading document's stored size, refusing a load past the budget", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({ a: 400, b: 400, c: 300 });
      const docA = new Y.Doc();
      const docB = new Y.Doc();
      await load(guard, "a", docA);
      await load(guard, "b", docB);
      expect(guard.heldBytes()).toBe(800);
      // Concurrent loads can't all pass: b's bytes are held while it loads.
      await expect(load(guard, "c")).rejects.toEqual({ reason: "server_busy" });
      expect(String(warn.mock.calls.at(-1)?.[0])).toContain("server_busy");
      // A failed load (Hocuspocus destroys its document) gives them back.
      docB.destroy();
      expect(guard.heldBytes()).toBe(400);
      await expect(load(guard, "c")).resolves.toBeUndefined();
      // Loaded: the reservation becomes the document's encoded size.
      docA.getText("t").insert(0, "hello");
      await loaded(guard, "a", docA);
      const encodedA = Y.encodeStateAsUpdate(docA).byteLength;
      expect(guard.heldBytes()).toBe(300 + encodedA);
      // Updates since the last store count until the next store.
      await guard.onChange({
        document: docA,
        documentName: "a",
        update: new Uint8Array(50),
      } as unknown as Parameters<Guard["onChange"]>[0]);
      expect(guard.heldBytes()).toBe(350 + encodedA);
      guard.recordStored("a", 10);
      expect(guard.heldBytes()).toBe(310);
      // Unloading gives its bytes back.
      await unloaded(guard, "a");
      expect(guard.heldBytes()).toBe(300);
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses a load once the loaded documents reach the budget", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({});
      guard.recordStored("full", BUDGET);
      // A new document (no stored row) is refused too.
      await expect(load(guard, "new")).rejects.toEqual({
        reason: "server_busy",
      });
      await unloaded(guard, "full");
      await expect(load(guard, "new")).resolves.toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("lets the tab list and Playground load past it", async () => {
    const guard = guardWith({ playground: 500, "global-tabs": 100 });
    guard.recordStored("full", 2 * BUDGET);
    await expect(load(guard, "playground")).resolves.toBeUndefined();
    await expect(load(guard, "global-tabs")).resolves.toBeUndefined();
    // Their bytes still count.
    expect(guard.heldBytes()).toBe(2 * BUDGET + 600);
  });

  it("refuses an update that adds content past it, on any document", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({});
      guard.recordStored("other", BUDGET - 10);
      guard.recordStored("small", 5);
      await expect(
        guard.beforeHandleMessage(
          updateFrame("small", paragraph(), new Y.Doc()),
        ),
      ).rejects.toEqual(SERVER_BUSY);
      expect(String(warn.mock.calls.at(-1)?.[0])).toContain("ws_server_busy");
      // Room again once the other document unloads.
      await unloaded(guard, "other");
      await expect(
        guard.beforeHandleMessage(
          updateFrame("small", paragraph(), new Y.Doc()),
        ),
      ).resolves.toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("lets a delete-only update through past it, as at the size cap", async () => {
    // The root sweep logs the test root once (`ws_root_rejected`).
    const warn = quiet();
    try {
      const guard = guardWith({});
      guard.recordStored("other", 2 * BUDGET);
      const server = new Y.Doc();
      server.getText("t").insert(0, "hello world");
      guard.recordStored("small", 5);
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const before = Y.encodeStateVector(client);
      client.getText("t").delete(0, 5);
      const deletion = Y.encodeStateAsUpdate(client, before);
      await expect(
        guard.beforeHandleMessage(updateFrame("small", deletion, server)),
      ).resolves.toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  /** What the guard reads of Hocuspocus: the loaded and loading names. */
  const hocuspocus = () => ({
    documents: new Map<string, unknown>(),
    loadingDocuments: new Map<string, unknown>(),
  });
  type Instance = ReturnType<typeof hocuspocus>;
  /** Hocuspocus's load: `onLoadDocument`, then `afterLoadDocument`. */
  const loadIn = async (
    guard: Guard,
    instance: Instance,
    documentName: string,
    document: Y.Doc,
  ) => {
    instance.loadingDocuments.set(documentName, document);
    try {
      const payload = {
        instance,
        document,
        documentName,
        requestHeaders: new Headers(),
      } as unknown as Parameters<Guard["onLoadDocument"]>[0];
      await guard.onLoadDocument(payload);
      await guard.afterLoadDocument(payload);
      instance.documents.set(documentName, document);
    } finally {
      instance.loadingDocuments.delete(documentName);
    }
  };
  const withText = (length: number) => {
    const document = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("x".repeat(length))]);
    document.getXmlFragment("default").insert(0, [paragraph]);
    return document;
  };

  it("holds nothing for a document whose afterLoadDocument threw in the guard", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({ broken: 600, next: 900 });
      const instance = hocuspocus();
      const broken = withText(10);
      spyOn(broken, "getXmlFragment").mockImplementation(() => {
        throw new Error("sweep failed");
      });
      // Hocuspocus drops the document without destroying it.
      await expect(loadIn(guard, instance, "broken", broken)).rejects.toThrow(
        "sweep failed",
      );
      expect(broken.isDestroyed).toBe(false);
      expect(guard.heldBytes()).toBe(0);
      // The budget recovers: a load that needs its 600 bytes passes.
      await expect(
        loadIn(guard, instance, "next", new Y.Doc()),
      ).resolves.toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("holds nothing for a document whose later afterLoadDocument threw", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({ kept: 50, next: 900 });
      const instance = hocuspocus();
      const kept = new Y.Doc();
      await loadIn(guard, instance, "kept", kept);
      const keptBytes = Y.encodeStateAsUpdate(kept).byteLength;
      const broken = withText(600);
      instance.loadingDocuments.set("broken", broken);
      await guard.onLoadDocument({
        instance,
        document: broken,
        documentName: "broken",
        requestHeaders: new Headers(),
      } as unknown as Parameters<Guard["onLoadDocument"]>[0]);
      // The guard's hook ran; the next extension's throws, so Hocuspocus
      // drops the document: never in `documents`, no unload hook.
      await guard.afterLoadDocument({
        instance,
        document: broken,
        documentName: "broken",
      } as unknown as Parameters<Guard["afterLoadDocument"]>[0]);
      expect(guard.heldBytes()).toBeGreaterThan(600);
      instance.loadingDocuments.delete("broken");
      // Only the document still loaded counts.
      expect(guard.heldBytes()).toBe(keptBytes);
      await expect(
        loadIn(guard, instance, "next", new Y.Doc()),
      ).resolves.toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses to serve a second Hocuspocus instance", async () => {
    const guard = guardWith({ a: 10, b: 10 });
    await loadIn(guard, hocuspocus(), "a", new Y.Doc());
    // Its sizes would be pruned against the first instance's documents.
    await expect(loadIn(guard, hocuspocus(), "b", new Y.Doc())).rejects.toThrow(
      "DocumentGuard serves one Hocuspocus instance",
    );
  });

  it("lets an operator's takedown load past it", async () => {
    const warn = quiet();
    try {
      const guard = guardWith({ "s-share": 300 });
      guard.recordStored("full", BUDGET);
      const takedown = (context: unknown) =>
        guard.onLoadDocument({
          context,
          document: new Y.Doc(),
          documentName: "s-share",
          requestHeaders: new Headers(),
        } as unknown as Parameters<Guard["onLoadDocument"]>[0]);
      await expect(takedown({})).rejects.toEqual({ reason: "server_busy" });
      await expect(takedown(OPERATOR_CONTEXT)).resolves.toBeUndefined();
      // Its bytes still count.
      expect(guard.heldBytes()).toBe(BUDGET + 300);
    } finally {
      warn.mockRestore();
    }
  });

  it("is off at 0: nothing is refused", async () => {
    const guard = guardWith({ big: 10 * BUDGET }, 0);
    guard.recordStored("other", 10 * BUDGET);
    await expect(load(guard, "big")).resolves.toBeUndefined();
    await expect(
      guard.beforeHandleMessage(updateFrame("big", paragraph(), new Y.Doc())),
    ).resolves.toBeUndefined();
  });
});
