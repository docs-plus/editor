import { describe, expect, it, spyOn } from "bun:test";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import {
  ALLOWED_ROOTS,
  allowedRootsFor,
  documentKindOf,
  parseRootAllowlistMode,
} from "@/lib/security/doc-roots";
import {
  DocumentGuard,
  inspectUpdate,
  SCHEMA_REJECTED,
} from "@/lib/security/hocus-document-guard";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

const SHARE = "share:0b0e0f6a-8c1d-4e2f-9a3b-4c5d6e7f8a9b";

/** Runs `change` on `doc` and returns the update it produced. */
function updateOf(doc: Y.Doc, change: () => void): Uint8Array {
  const updates: Uint8Array[] = [];
  const listen = (update: Uint8Array) => updates.push(update);
  doc.on("update", listen);
  try {
    change();
  } finally {
    doc.off("update", listen);
  }
  return Y.mergeUpdates(updates);
}

/** A server copy and a client synced to it. */
function pair(seed?: (doc: Y.Doc) => void): { server: Y.Doc; client: Y.Doc } {
  const server = new Y.Doc();
  if (seed) seed(server);
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  return { server, client };
}

function paragraph(text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  element.insert(0, [content]);
  return element;
}

const roots = (update: Uint8Array, name: string, document?: Y.Doc) =>
  inspectUpdate(update, { document, allowedRoots: allowedRootsFor(name, true) })
    ?.roots;

describe("root allowlist per document kind (comments design §7.1)", () => {
  it("names each document's kind", () => {
    expect(documentKindOf("global-tabs")).toBe("tabs");
    expect(documentKindOf("global-tabs-e2e1", true)).toBe("tabs");
    expect(documentKindOf("global-tabs-e2e1", false)).toBe("sandbox");
    expect(documentKindOf(SHARE)).toBe("share");
    expect(documentKindOf("playground")).toBe("playground");
    expect(documentKindOf("b1946ac9-2f7c-4c4e-9f5a-1f6b2d3c4e5f")).toBe(
      "sandbox",
    );
  });

  it("allows only the roots each kind writes", () => {
    expect([...ALLOWED_ROOTS.tabs]).toEqual(["tabs", "meta"]);
    expect([...ALLOWED_ROOTS.share]).toEqual(["default", "comments"]);
    expect([...ALLOWED_ROOTS.playground]).toEqual(["default"]);
    expect([...ALLOWED_ROOTS.sandbox]).toEqual(["default"]);
  });

  it("parses HOCUS_ROOT_ALLOWLIST, defaulting to log", () => {
    expect(parseRootAllowlistMode(undefined)).toBe("log");
    expect(parseRootAllowlistMode("")).toBe("log");
    expect(parseRootAllowlistMode("bogus")).toBe("log");
    expect(parseRootAllowlistMode(" ON ")).toBe("on");
    expect(parseRootAllowlistMode("off")).toBe("off");
  });
});

describe("inspectUpdate roots (comments design §7.1–§7.2)", () => {
  it("passes typing, blocks and marks in the editor fragment", () => {
    const { server, client } = pair((doc) =>
      doc.getXmlFragment("default").insert(0, [paragraph("hello")]),
    );
    const fragment = client.getXmlFragment("default");
    const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const typed = updateOf(client, () => text.insert(5, " world"));
    const bold = updateOf(client, () => text.format(0, 5, { bold: true }));
    const block = updateOf(client, () =>
      fragment.insert(1, [paragraph("next")]),
    );
    for (const update of [typed, bold, block])
      expect(roots(update, "doc", server)).toEqual([]);
  });

  it("refuses a root the kind doesn't allow, per kind", () => {
    // A fresh document each time: a new key encodes its root's name.
    const write = (name: string) => {
      const doc = new Y.Doc();
      return updateOf(doc, () => doc.getMap(name).set("k", 1));
    };
    const doc = new Y.Doc();
    expect(roots(write("evil"), "doc")).toEqual(["evil"]);
    expect(roots(write("comments"), "doc")).toEqual(["comments"]);
    expect(roots(write("comments"), "playground")).toEqual(["comments"]);
    expect(roots(write("comments"), SHARE)).toEqual([]);
    expect(roots(write("meta"), SHARE)).toEqual(["meta"]);
    expect(roots(write("meta"), "global-tabs")).toEqual([]);
    const array = updateOf(doc, () => doc.getArray("tabs").push(["x"]));
    expect(roots(array, "global-tabs")).toEqual([]);
    const fragment = updateOf(doc, () =>
      doc.getXmlFragment("default").insert(0, [paragraph("x")]),
    );
    expect(roots(fragment, "global-tabs")).toEqual(["default"]);
  });

  it("finds the root of nested types created in the same update", () => {
    const doc = new Y.Doc();
    const update = updateOf(doc, () => {
      const outer = new Y.Map<unknown>();
      doc.getMap("evil").set("outer", outer);
      const inner = new Y.Array<unknown>();
      outer.set("inner", inner);
      inner.push(["deep"]);
    });
    expect(roots(update, "doc")).toEqual(["evil"]);
  });

  it("finds the root of a nested type the server already holds", () => {
    const { server, client } = pair((doc) => {
      const nested = new Y.Map<unknown>();
      doc.getMap("legacy").set("nested", nested);
    });
    const nested = client.getMap("legacy").get("nested") as Y.Map<unknown>;
    const update = updateOf(client, () => nested.set("k", "v"));
    // Encoded with a parent id, not a root name: only the server knows.
    expect(roots(update, "doc", server)).toEqual(["legacy"]);
    expect(roots(update, "doc")).toEqual([]);
  });

  it("follows an overwrite's origin chain into the server's document", () => {
    const { server, client } = pair((doc) => doc.getMap("legacy").set("k", 1));
    const update = updateOf(client, () => client.getMap("legacy").set("k", 2));
    expect(roots(update, "doc", server)).toEqual(["legacy"]);
  });

  it("passes items whose origin is not on the server yet (pending)", () => {
    const offline = new Y.Doc();
    offline.getMap("legacy").set("k", 1);
    const update = updateOf(offline, () =>
      offline.getMap("legacy").set("k", 2),
    );
    expect(roots(update, "doc", new Y.Doc())).toEqual([]);
  });

  it("refuses deleting from a disallowed root and only what is new", () => {
    const { server, client } = pair((doc) => {
      doc.getMap("legacy").set("k", 1);
      doc.getXmlFragment("default").insert(0, [paragraph("text")]);
    });
    const removal = updateOf(client, () => client.getMap("legacy").delete("k"));
    expect(roots(removal, "doc", server)).toEqual(["legacy"]);
    const text = updateOf(client, () =>
      client.getXmlFragment("default").delete(0, 1),
    );
    expect(roots(text, "doc", server)).toEqual([]);
    // Once the server has applied it, a resend (a later sync step 2
    // carries the whole delete set) changes nothing and passes.
    Y.applyUpdate(server, removal);
    expect(roots(removal, "doc", server)).toEqual([]);
  });

  it("walks delete ranges that span roots", () => {
    const { server, client } = pair((doc) =>
      doc.transact(() => {
        doc.getXmlFragment("default").insert(0, [paragraph("a")]);
        doc.getMap("legacy").set("k", 1);
        doc.getXmlFragment("default").insert(1, [paragraph("b")]);
      }),
    );
    const update = updateOf(client, () =>
      client.transact(() => {
        client.getXmlFragment("default").delete(0, 2);
        client.getMap("legacy").delete("k");
      }),
    );
    expect(Y.decodeUpdate(update).ds.clients.size).toBe(1);
    expect(roots(update, "doc", server)).toEqual(["legacy"]);
  });

  it("skips delete ranges past the server's state", () => {
    const encoder = new Y.UpdateEncoderV1();
    encoding.writeVarUint(encoder.restEncoder, 0); // no structs
    encoding.writeVarUint(encoder.restEncoder, 1); // one client
    encoding.writeVarUint(encoder.restEncoder, 42);
    encoding.writeVarUint(encoder.restEncoder, 1);
    encoder.writeDsClock(10_000);
    encoder.writeDsLen(2 ** 31);
    const update = encoder.toUint8Array();
    const server = new Y.Doc();
    server.clientID = 42;
    server.getMap("legacy").set("k", 1);
    expect(roots(update, "doc", server)).toEqual([]);
  });

  it("caps and truncates what it reports", () => {
    const doc = new Y.Doc();
    const update = updateOf(doc, () => {
      for (const name of ["a", "b", "c", "d", "x".repeat(100)])
        doc.getMap(name).set("k", 1);
    });
    const found = roots(update, "doc") ?? [];
    expect(found).toEqual(["a", "b", "c"]);
    const long = updateOf(doc, () => doc.getMap("y".repeat(100)).set("k", 1));
    expect(roots(long, "doc")).toEqual(["y".repeat(40)]);
  });
});

describe("DocumentGuard root allowlist modes", () => {
  /** Sync update frame for `name` carrying `update`. */
  function updateFrame(name: string, update: Uint8Array): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, name);
    encoding.writeVarUint(encoder, 0); // Sync
    encoding.writeVarUint(encoder, 2); // update
    encoding.writeVarUint8Array(encoder, update);
    return encoding.toUint8Array(encoder);
  }

  function setup(
    mode: "off" | "log" | "on" | undefined,
    clock = { now: 0 },
    document = new Y.Doc(),
  ) {
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      rootAllowlist: mode,
      now: () => clock.now,
    });
    const run = (name: string, update: Uint8Array) =>
      guard.beforeHandleMessage({
        documentName: name,
        update: updateFrame(name, update),
        requestHeaders: new Headers(),
        document,
      } as unknown as Parameters<DocumentGuard["beforeHandleMessage"]>[0]);
    return { guard, run };
  }

  const stray = () => {
    const doc = new Y.Doc();
    return updateOf(doc, () => doc.getMap("evil").set("k", 1));
  };

  async function logged(action: () => Promise<unknown>) {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const outcome = await action().then(
        () => "passed",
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

  it("on: refuses with schema_rejected and logs every refusal", async () => {
    const { run } = setup("on");
    const first = await logged(() => run("doc", stray()));
    expect(first.outcome).toEqual(SCHEMA_REJECTED);
    expect(first.events).toEqual([
      expect.objectContaining({
        event: "ws_root_rejected",
        documentName: "doc",
        kind: "sandbox",
        roots: ["evil"],
        enforced: true,
      }),
    ]);
    const second = await logged(() => run("doc", stray()));
    expect(second.outcome).toEqual(SCHEMA_REJECTED);
    expect(second.events).toHaveLength(1);
  });

  it("log (the default): applies the update and logs once per window", async () => {
    const clock = { now: 0 };
    const { guard, run } = setup(undefined, clock);
    const first = await logged(() => run("doc", stray()));
    expect(first.outcome).toBe("passed");
    expect(first.events).toEqual([
      expect.objectContaining({
        event: "ws_root_rejected",
        documentName: "doc",
        roots: ["evil"],
        enforced: false,
        held: 0,
      }),
    ]);
    const held = await logged(async () => {
      await run("doc", stray());
      await run("doc", stray());
    });
    expect(held.events).toEqual([]);
    clock.now = 61_000;
    const next = await logged(() => run("doc", stray()));
    expect(next.events).toEqual([
      expect.objectContaining({ event: "ws_root_rejected", held: 2 }),
    ]);
    await run("doc", stray()).catch(() => {});
    const unload = await logged(() =>
      guard.afterUnloadDocument({
        documentName: "doc",
      } as Parameters<DocumentGuard["afterUnloadDocument"]>[0]),
    );
    expect(unload.events).toEqual([
      expect.objectContaining({ event: "ws_root_rejected", held: 1 }),
    ]);
  });

  /**
   * A server copy whose struct store throws once the update's delete set is
   * walked: the root check fails, the name check doesn't.
   */
  function failingRootCheck() {
    const server = new Y.Doc();
    server.getMap("legacy").set("k", 1);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const removal = updateOf(client, () => client.getMap("legacy").delete("k"));
    const clients = server.store.clients;
    const get = clients.get.bind(clients);
    let armed = false;
    clients.get = (client: number) => {
      if (armed) throw new Error("forced");
      return get(client);
    };
    return { server, removal, arm: () => (armed = true) };
  }

  it("log never refuses, even when the root check throws", async () => {
    const { server, removal, arm } = failingRootCheck();
    const { run } = setup("log", { now: 0 }, server);
    arm();
    const result = await logged(() => run("doc", removal));
    expect(result.outcome).toBe("passed");
    expect(result.events).toEqual([
      expect.objectContaining({
        event: "ws_root_rejected",
        failed: true,
        enforced: false,
      }),
    ]);
    expect(
      inspectUpdate(removal, {
        document: server,
        allowedRoots: allowedRootsFor("doc"),
      }),
    ).toMatchObject({ names: [], roots: null, overlap: false });
  });

  it("on fails closed when the root check throws", async () => {
    const { server, removal, arm } = failingRootCheck();
    const { run } = setup("on", { now: 0 }, server);
    arm();
    const result = await logged(() => run("doc", removal));
    expect(result.outcome).toEqual(SCHEMA_REJECTED);
    expect(result.events[0]).toMatchObject({ failed: true, enforced: true });
  });

  it("off: never checks roots", async () => {
    const { run } = setup("off");
    const result = await logged(() => run("doc", stray()));
    expect(result).toEqual({ outcome: "passed", events: [] });
  });

  it("still refuses unknown schema names first in log mode", async () => {
    const { run } = setup("log");
    const doc = new Y.Doc();
    const update = updateOf(doc, () =>
      doc.getXmlFragment("default").insert(0, [new Y.XmlElement("zzz")]),
    );
    const result = await logged(() => run("doc", update));
    expect(result.outcome).toEqual(SCHEMA_REJECTED);
    expect(result.events[0]).toMatchObject({ event: "ws_unknown_schema_name" });
  });
});

describe("inspectUpdate per-update cost (it runs on every update)", () => {
  /** A 2,000-paragraph document, a server copy, and keystroke updates. */
  function typingFixture(keystrokes: number) {
    const { server, client } = pair((doc) =>
      doc.getXmlFragment("default").insert(
        0,
        Array.from({ length: 2000 }, (_, index) =>
          paragraph(`Paragraph ${index} with some ordinary words in it.`),
        ),
      ),
    );
    const fragment = client.getXmlFragment("default");
    const updates: Uint8Array[] = [];
    for (let index = 0; index < keystrokes; index++) {
      const block = fragment.get((index * 37) % 2000) as Y.XmlElement;
      const text = block.get(0) as Y.XmlText;
      updates.push(updateOf(client, () => text.insert(text.length, "x")));
    }
    for (const update of updates) Y.applyUpdate(server, update);
    return { server, updates };
  }

  it("checks a keystroke in microseconds on a 2,000-block document", () => {
    const { server, updates } = typingFixture(1000);
    const allowedRoots = allowedRootsFor("doc");
    const time = (withRoots: boolean) => () => {
      const start = performance.now();
      for (const update of updates)
        inspectUpdate(update, {
          document: server,
          allowedRoots: withRoots ? allowedRoots : undefined,
        });
      return (performance.now() - start) / updates.length;
    };
    time(true)(); // warm up
    const perUpdate = fastestOf(time(true), budget(0.05));
    const namesOnly = fastestOf(time(false), budget(0.05));
    console.info(
      `[bench] inspectUpdate per keystroke: ${(perUpdate * 1000).toFixed(1)} µs with roots, ${(namesOnly * 1000).toFixed(1)} µs names only`,
    );
    expect(perUpdate).toBeLessThan(budget(0.05));
  });

  it("walks a sync step 2's whole delete set in linear time", () => {
    const { server, client } = pair((doc) =>
      doc.getXmlFragment("default").insert(
        0,
        Array.from({ length: 2000 }, (_, index) => paragraph(`p${index}`)),
      ),
    );
    const fragment = client.getXmlFragment("default");
    for (let index = 0; index < 1000; index++) {
      const deletion = updateOf(client, () => fragment.delete(index, 1));
      Y.applyUpdate(server, deletion);
    }
    // A reconnecting client's step 2: the whole delete set, already applied.
    const step2 = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    const allowedRoots = allowedRootsFor("doc");
    const run = () => {
      const start = performance.now();
      expect(
        inspectUpdate(step2, { document: server, allowedRoots })?.roots,
      ).toEqual([]);
      return performance.now() - start;
    };
    run();
    expect(fastestOf(run, budget(5))).toBeLessThan(budget(5));
  });
});
