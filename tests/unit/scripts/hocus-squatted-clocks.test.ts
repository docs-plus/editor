/**
 * #414 against a real Hocus, with two real clients: Bob's sandbox session
 * (`collab-session`) and an attacker's provider that writes at Bob's next
 * clock under Bob's client id (read from awareness or a broadcast). Bob
 * keeps typing; every case ends with Bob's text on the server, in a fresh
 * reader's copy and in Bob's own, and Bob still syncing (no reload).
 */
import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import * as offline from "@/lib/offline";
import { forgetSentClocks } from "@/lib/offline/sent-record";
import { withClientVersion } from "@/lib/schema-version";
import { HOLD_TIMEOUT_MS } from "@/lib/sync/held-deletes";
import { parseSyncChecked } from "@/lib/sync/sync-check";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
  spawnHocusAt,
} from "@/tests/helpers/spawn-hocus";
import { interceptStorageWrites } from "@/tests/helpers/storage-writes";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusModule = typeof import("@/lib/hocuspocus");
type Provider = InstanceType<ProviderModule["HocuspocusProvider"]>;

const TIMEOUT_MS = 60_000;
const WAIT_MS = 20_000;

/** A real copy of a module, outside any `mock.module` (see collab-session-refusal.test.ts). */
function importUnmocked<T>(specifier: string): Promise<T> {
  const file = Bun.resolveSync(specifier, import.meta.dir);
  return import(`${file}?unmocked=${crypto.randomUUID()}`);
}

const previousProvider: ProviderModule = {
  ...(await import("@hocuspocus/provider")),
};
const previousHocuspocus: HocuspocusModule = {
  ...(await import("@/lib/hocuspocus")),
};
const realProvider = await importUnmocked<ProviderModule>(
  "@hocuspocus/provider",
);
mock.module("@hocuspocus/provider", () => realProvider);
/**
 * The device copy, for the cases that reload: the browser's store is null
 * here (no IndexedDB), and `mock.module` patches the real namespace in
 * place, so it is copied first.
 */
let deviceStore: offline.LocalDocStore | null = null;
const realOffline = { ...offline };
mock.module("@/lib/offline", () => ({
  ...realOffline,
  getLocalDocStore: () => deviceStore ?? realOffline.getLocalDocStore(),
}));
const { HocuspocusProvider, WebSocketStatus } = realProvider;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}

let hocus: SpawnedHocus | null = null;
const cleanups: (() => void)[] = [];

/** Databases tests passed as `DB_PATH`, removed once Hocus has stopped. */
const databases: string[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await hocus?.stop();
  hocus = null;
  for (const dbPath of databases.splice(0))
    rmSync(path.dirname(dbPath), { recursive: true, force: true });
  delete window.__HOCUS_URL;
  resetModules();
});

afterAll(() => {
  mock.module("@/lib/offline", () => realOffline);
  mock.module("@hocuspocus/provider", () => previousProvider);
  mock.module("@/lib/hocuspocus", () => previousHocuspocus);
});

/** The paragraph's text, or "" before it exists. */
const text = (doc: Y.Doc) => {
  const paragraph = doc.getXmlFragment("default").get(0);
  if (!(paragraph instanceof Y.XmlElement)) return "";
  return (paragraph.get(0) as Y.XmlText | undefined)?.toString() ?? "";
};
const paragraphText = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;

/** A provider of its own, on its own socket. */
async function client(name: string, doc = new Y.Doc()): Promise<Provider> {
  const provider = new HocuspocusProvider({
    url: withClientVersion((hocus as SpawnedHocus).url),
    name,
    document: doc,
  });
  cleanups.push(() => provider.destroy());
  await waitFor(() => provider.isSynced, `${name} synced`);
  return provider;
}

/** What a fresh reader gets from the server now. */
async function stored(name: string): Promise<string> {
  const reader = new Y.Doc();
  const provider = await client(name, reader);
  const value = text(reader);
  provider.destroy();
  return value;
}

/** Sends `update` on `provider`'s socket as an ordinary update frame. */
function sendRaw(provider: Provider, update: Uint8Array): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, provider.effectiveName);
  encoding.writeVarUint(encoder, 0); // Sync
  encoding.writeVarUint(encoder, 2); // update
  encoding.writeVarUint8Array(encoder, update);
  provider.configuration.websocketProvider.send(encoding.toUint8Array(encoder));
}

/**
 * Holds what `socket` receives until the returned release: Bob's copy of a
 * broadcast still on its way while he types.
 */
function holdIncoming(socket: {
  emit: (event: string, ...args: unknown[]) => unknown;
}) {
  const emit = socket.emit.bind(socket);
  const held: unknown[][] = [];
  socket.emit = (event: string, ...args: unknown[]) =>
    event === "message" ? held.push(args) : emit(event, ...args);
  return () => {
    socket.emit = emit;
    for (const args of held.splice(0)) emit("message", ...args);
  };
}

/** Drops what `socket` receives until the returned restore: frames lost with it. */
function dropIncoming(socket: {
  emit: (event: string, ...args: unknown[]) => unknown;
}) {
  const emit = socket.emit.bind(socket);
  socket.emit = (event: string, ...args: unknown[]) =>
    event === "message" ? undefined : emit(event, ...args);
  return () => {
    socket.emit = emit;
  };
}

async function bobSession(env: Record<string, string> = {}) {
  hocus = await spawnHocus(env);
  window.__HOCUS_URL = hocus.url;
  const hocuspocus = await importUnmocked<HocuspocusModule>("@/lib/hocuspocus");
  mock.module("@/lib/hocuspocus", () => hocuspocus);
  const sessions = await importFresh<typeof import("@/lib/collab-session")>(
    "@/lib/collab-session",
  );
  const name = crypto.randomUUID();
  const session = sessions.acquireCollabSession(name);
  const socket = hocuspocus.getSharedHocuspocusSocket();
  cleanups.push(() => {
    session.provider.destroy();
    socket.destroy();
  });
  await waitFor(() => session.provider.isSynced, "Bob synced");
  const bob = session.doc;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("some text")]);
  bob.getXmlFragment("default").insert(0, [paragraph]);
  await waitFor(() => !session.provider.hasUnsyncedChanges, "Bob's text");
  return { name, session, socket, bob, sessions };
}

describe("a struct planted at Bob's next clock (#414)", () => {
  it(
    "pending: Bob's next keystrokes land, and nobody is refused",
    async () => {
      const { name, session, bob } = await bobSession();
      const attacker = await client(name);
      // Under a parent nobody sends: pending on the server forever.
      sendRaw(
        attacker,
        encodeUpdate([
          {
            client: bob.clientID,
            clock: Y.getState(bob.store, bob.clientID),
            structs: [
              {
                kind: "item",
                parent: { client: 1, clock: 0 },
                content: { k: "string", s: "ZZ" },
              },
            ],
          },
        ]),
      );
      await Bun.sleep(300);
      for (const typed of ["H", "i", " "])
        paragraphText(bob).insert(text(bob).indexOf("some"), typed);
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(text(bob)).toBe("Hi some text");
      expect(await stored(name)).toBe("Hi some text");
      expect(text(attacker.document)).toBe("Hi some text");
      expect(session.rejectedReason).toBeNull();
      const logs = (hocus as SpawnedHocus).logs();
      expect(logs).toContain("update_overlap_cut");
      expect(logs).not.toContain('"ws_update_overlap"');
    },
    TIMEOUT_MS,
  );

  it(
    "integrated while Bob is offline: his session re-issues and converges",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      // Bob drops off and keeps typing.
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      paragraphText(bob).insert(0, "Hi ");
      // Meanwhile the attacker writes at Bob's next clock, under his id.
      const attackerDoc = new Y.Doc();
      const attacker = await client(name, attackerDoc);
      attackerDoc.clientID = before;
      paragraphText(attackerDoc).insert(9, "ZZ");
      await waitFor(() => !attacker.hasUnsyncedChanges, "attacker acked");
      expect(await stored(name)).toBe("some textZZ");
      void socket.connect();
      // Refused once, re-issued under a fresh id, rejoined after backoff.
      await waitFor(
        () =>
          bob.clientID !== before &&
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges,
        "Bob recovered",
      );
      expect(text(bob)).toBe("Hi some text");
      expect(await stored(name)).toBe("Hi some text");
      await waitFor(() => text(attackerDoc) === "Hi some text", "attacker");
      expect(session.rejectedReason).toBeNull();
      // Presence moved with the id.
      expect(session.provider.awareness?.clientID).toBe(bob.clientID);

      // And Bob keeps typing, next to his moved run too.
      paragraphText(bob).insert(0, ">");
      paragraphText(bob).insert(4, "all ");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(text(bob)).toBe(">Hi all some text");
      expect(await stored(name)).toBe(">Hi all some text");
      expect((hocus as SpawnedHocus).logs()).toContain('"kind":"placement"');
    },
    TIMEOUT_MS,
  );

  it(
    "integrated with Bob's placement and deleted, while he types: his session catches it",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      const attacker = await client(name);
      const release = holdIncoming(socket as never);
      // Where Bob types next, as he'd place it, deleted: the server can't
      // tell it from his own repeat, and skips his frames there.
      sendRaw(
        attacker,
        encodeUpdate([
          {
            client: before,
            clock: next,
            structs: [
              {
                kind: "item",
                origin: { client: before, clock: next - 1 },
                content: { k: "deleted", len: 2 },
              },
            ],
          },
        ]),
      );
      await waitFor(
        () => Y.getState(attacker.document.store, before) === next + 2,
        "plant applied",
      );
      paragraphText(bob).insert(9, "b");
      paragraphText(bob).insert(10, "c");
      await Bun.sleep(300);
      expect(await stored(name)).toBe("some text");
      // The broadcast reaches Bob: his session moves his clocks before Yjs
      // applies it, and deletes the squatted ones on the server.
      release();
      await waitFor(
        () => bob.clientID !== before && !session.provider.hasUnsyncedChanges,
        "Bob recovered",
      );
      expect(text(bob)).toBe("some textbc");
      expect(await stored(name)).toBe("some textbc");
      expect(session.rejectedReason).toBeNull();
      expect(session.provider.awareness?.clientID).toBe(bob.clientID);
      paragraphText(bob).insert(11, "d");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("some textbcd");
      await waitFor(() => text(attacker.document) === "some textbcd", "peer");
    },
    TIMEOUT_MS,
  );

  it(
    "integrated while Bob is idle: Yjs moves him to a fresh id, presence follows",
    async () => {
      const { name, session, bob } = await bobSession();
      const before = bob.clientID;
      const attackerDoc = new Y.Doc();
      await client(name, attackerDoc);
      attackerDoc.clientID = before;
      paragraphText(attackerDoc).insert(9, "ZZ");
      await waitFor(() => bob.clientID !== before, "Bob moved");
      expect(session.provider.awareness?.clientID).toBe(bob.clientID);
      paragraphText(bob).insert(0, "Hi ");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("Hi some textZZ");
      expect(text(bob)).toBe("Hi some textZZ");
      expect(session.rejectedReason).toBeNull();
    },
    TIMEOUT_MS,
  );
});

/** How a plant makes the server hold someone's next clocks collected. */
type PlantShape = "sent" | "server" | "anchored" | "later";

const SHAPES: Record<PlantShape, string> = {
  sent: "sent collected",
  server: "collected by the server",
  anchored: "anchored on a collected struct",
  later: "deleted by a later update",
};

/**
 * A plant of `length` clocks at `victim`'s `next` clock, as `attacker`
 * sends it, in one or two updates:
 * - `sent`: a GC struct;
 * - `server`: text under the victim's id inside a paragraph of the
 *   attacker's own that the same update deletes;
 * - `anchored`: text under the victim's id anchored on a collected struct
 *   of the attacker's own, which Yjs integrates collected;
 * - `later`: the `server` text, its paragraph deleted by a second update.
 */
function collectedPlant(
  attacker: Provider,
  victim: number,
  next: number,
  length: number,
  shape: PlantShape,
): Uint8Array[] {
  const own = 424_242;
  if (shape === "sent")
    return [
      encodeUpdate([
        { client: victim, clock: next, structs: [{ kind: "gc", len: length }] },
      ]),
    ];
  if (shape === "anchored")
    return [
      encodeUpdate([
        { client: own, clock: 0, structs: [{ kind: "gc", len: 1 }] },
        {
          client: victim,
          clock: next,
          structs: [
            {
              kind: "item",
              origin: { client: own, clock: 0 },
              content: { k: "string", s: "z".repeat(length) },
            },
          ],
        },
      ]),
    ];
  const copy = new Y.Doc();
  copy.clientID = own;
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(attacker.document));
  let updates: Uint8Array[] = [];
  copy.on("update", (update: Uint8Array) => updates.push(update));
  const fragment = copy.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  fragment.push([paragraph]);
  copy.clientID = victim;
  paragraph.insert(0, [new Y.XmlText("z".repeat(length))]);
  copy.clientID = own;
  const frames: Uint8Array[] = [];
  if (shape === "later") {
    frames.push(Y.mergeUpdates(updates));
    updates = [];
  }
  fragment.delete(fragment.length - 1, 1);
  frames.push(Y.mergeUpdates(updates));
  return frames;
}

describe("a collected struct planted at Bob's next clock (#421)", () => {
  // Shorter than his offline run, or past it; each shape; and with a
  // Hocus restart before he reconnects.
  const cases: { shape: PlantShape; length: number; restart: boolean }[] = [
    ...(["sent", "server"] as const).flatMap((shape) =>
      [1, 20].map((length) => ({ shape, length, restart: false })),
    ),
    { shape: "anchored", length: 20, restart: false },
    { shape: "later", length: 20, restart: false },
    { shape: "sent", length: 1, restart: true },
    { shape: "later", length: 20, restart: true },
  ];
  for (const { shape, length, restart } of cases)
    it(
      `while Bob is offline (${SHAPES[shape]}, ${length} clocks${restart ? ", Hocus restarts" : ""}): his session re-issues, nothing is lost`,
      async () => {
        const dbPath = createTempDbPath();
        databases.push(dbPath);
        const { name, session, socket, bob } = await bobSession({
          DB_PATH: dbPath,
        });
        const before = bob.clientID;
        const next = Y.getState(bob.store, before);
        socket.disconnect();
        await waitFor(
          () => socket.status === WebSocketStatus.Disconnected,
          "Bob offline",
        );
        paragraphText(bob).insert(0, "Hi ");
        // No placement to guess: only his id and next clock.
        const attacker = await client(name);
        for (const frame of collectedPlant(
          attacker,
          before,
          next,
          length,
          shape,
        ))
          sendRaw(attacker, frame);
        // Applied, and collected (a later delete comes in its own frame).
        await waitFor(() => {
          const structs = attacker.document.store.clients.get(before);
          return (
            Y.getState(attacker.document.store, before) >= next + length &&
            structs !== undefined &&
            !(structs[Y.findIndexSS(structs, next)] instanceof Y.Item)
          );
        }, "plant applied");
        if (restart) {
          // Stored and unloaded on the way down; loaded again on the way up.
          attacker.destroy();
          const port = Number(new URL((hocus as SpawnedHocus).url).port);
          await (hocus as SpawnedHocus).stop();
          hocus = await spawnHocusAt(port, { DB_PATH: dbPath });
        }
        void socket.connect();
        await waitFor(
          () =>
            bob.clientID !== before &&
            session.provider.isSynced &&
            !session.provider.hasUnsyncedChanges,
          "Bob recovered",
        );
        expect(text(bob)).toBe("Hi some text");
        expect(await stored(name)).toBe("Hi some text");
        if (!restart)
          await waitFor(
            () => text(attacker.document) === "Hi some text",
            "peer",
          );
        expect(session.rejectedReason).toBeNull();
        expect((hocus as SpawnedHocus).logs()).toContain('"kind":"gc"');

        paragraphText(bob).insert(3, "all ");
        await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
        expect(await stored(name)).toBe("Hi all some text");
      },
      TIMEOUT_MS,
    );
});

describe("someone deleting the paragraph Bob is typing in (#421)", () => {
  it(
    "his keystroke that races the delete passes with no hint",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const fragment = bob.getXmlFragment("default");
      const second = new Y.XmlElement("paragraph");
      second.insert(0, [new Y.XmlText("xy")]);
      fragment.insert(1, [second]);
      await waitFor(() => !session.provider.hasUnsyncedChanges, "xy");
      const peer = await client(name);
      await waitFor(
        () => peer.document.getXmlFragment("default").length === 2,
        "peer sees xy",
      );
      // The delete is on its way to Bob while he types on after "y": his
      // keystroke hangs off text the server just collected.
      const release = holdIncoming(socket as never);
      peer.document.getXmlFragment("default").delete(1, 1);
      await waitFor(
        () => !peer.hasUnsyncedChanges,
        "delete applied on the server",
      );
      (second.get(0) as Y.XmlText).insert(2, "z");
      await Bun.sleep(300);
      release();
      await waitFor(
        () =>
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges &&
          fragment.length === 1,
        "Bob synced",
      );
      expect(bob.clientID).toBe(before);
      expect(session.rejectedReason).toBeNull();
      expect((hocus as SpawnedHocus).logs()).not.toContain("ws_update_overlap");
      expect(await stored(name)).toBe("some text");
      paragraphText(bob).insert(9, "!");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("some text!");
    },
    TIMEOUT_MS,
  );
});

/**
 * Text of `length` clocks under `victim`'s id at its `next` clock, in a
 * paragraph of the attacker's own that stays live, with only that text
 * deleted: one update. No placement to guess, and nothing collected.
 */
function deletedTextPlant(
  attacker: Provider,
  victim: number,
  length: number,
): Uint8Array {
  const own = 434_343;
  const copy = new Y.Doc();
  copy.clientID = own;
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(attacker.document));
  const updates: Uint8Array[] = [];
  copy.on("update", (update: Uint8Array) => updates.push(update));
  const paragraph = new Y.XmlElement("paragraph");
  const inside = new Y.XmlText();
  paragraph.insert(0, [inside]);
  copy.getXmlFragment("default").push([paragraph]);
  copy.clientID = victim;
  inside.insert(0, "z".repeat(length));
  copy.clientID = own;
  inside.delete(0, length);
  return Y.mergeUpdates(updates);
}

describe("deleted text planted at Bob's next clocks (#428)", () => {
  for (const length of [3, 20])
    it(
      `while Bob is offline (${length} clocks): his offline text survives, is re-issued, converges`,
      async () => {
        const { name, session, socket, bob } = await bobSession();
        const before = bob.clientID;
        const next = Y.getState(bob.store, before);
        socket.disconnect();
        await waitFor(
          () => socket.status === WebSocketStatus.Disconnected,
          "Bob offline",
        );
        paragraphText(bob).insert(0, "Hi ");
        const attacker = await client(name);
        sendRaw(attacker, deletedTextPlant(attacker, before, length));
        await waitFor(
          () =>
            Y.getState(attacker.document.store, before) === next + length &&
            attacker.document.getXmlFragment("default").length === 2,
          "plant applied",
        );
        void socket.connect();
        // Sync step 2 brings only the delete over his offline clocks: held
        // until his re-send is refused, re-issued, and never applied to it.
        await waitFor(
          () =>
            bob.clientID !== before &&
            session.provider.isSynced &&
            !session.provider.hasUnsyncedChanges,
          "Bob recovered",
        );
        expect(text(bob)).toBe("Hi some text");
        expect(await stored(name)).toBe("Hi some text");
        await waitFor(
          () => text(attacker.document) === "Hi some text",
          "attacker",
        );
        expect(session.rejectedReason).toBeNull();
        expect((hocus as SpawnedHocus).logs()).toContain('"kind":"placement"');

        paragraphText(bob).insert(3, "all ");
        await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
        expect(text(bob)).toBe("Hi all some text");
        expect(await stored(name)).toBe("Hi all some text");
      },
      TIMEOUT_MS,
    );

  it(
    "a peer's delete whose acknowledgement Bob lost still applies once his re-send passes",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const peer = await client(name);
      // Bob's frame lands, but the socket drops before its acknowledgement.
      const restore = dropIncoming(socket as never);
      paragraphText(bob).insert(0, "Hi ");
      await waitFor(() => text(peer.document) === "Hi some text", "landed");
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      restore();
      expect(session.provider.hasUnsyncedChanges).toBe(true);
      // A peer deletes his text while he's away.
      paragraphText(peer.document).delete(0, 3);
      await waitFor(() => !peer.hasUnsyncedChanges, "delete acked");
      expect(await stored(name)).toBe("some text");
      void socket.connect();
      await waitFor(
        () =>
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges &&
          text(bob) === "some text",
        "Bob synced",
      );
      expect(bob.clientID).toBe(before);
      expect(session.rejectedReason).toBeNull();
      expect((hocus as SpawnedHocus).logs()).not.toContain("ws_update_overlap");
      expect(await stored(name)).toBe("some text");
      paragraphText(bob).insert(9, "!");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("some text!");
    },
    TIMEOUT_MS,
  );
});

describe("deleted content at Bob's offline clocks with his predicted placement (#442)", () => {
  it(
    "his offline text survives: re-issued at the sync, with no refusal",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      // Offline, Bob types on at the end of his text, where his last caret
      // in awareness says he will.
      paragraphText(bob).insert(9, "b");
      paragraphText(bob).insert(10, "c");
      // Deleted content at his next clocks with that placement: the server
      // can't tell it from his own repeat.
      const attacker = await client(name);
      sendRaw(
        attacker,
        encodeUpdate([
          {
            client: before,
            clock: next,
            structs: [
              {
                kind: "item",
                origin: { client: before, clock: next - 1 },
                content: { k: "deleted", len: 2 },
              },
            ],
          },
        ]),
      );
      await waitFor(
        () => Y.getState(attacker.document.store, before) === next + 2,
        "plant applied",
      );
      void socket.connect();
      await waitFor(
        () =>
          bob.clientID !== before &&
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges,
        "Bob recovered",
      );
      expect(text(bob)).toBe("some textbc");
      expect(await stored(name)).toBe("some textbc");
      await waitFor(() => text(attacker.document) === "some textbc", "peer");
      expect(session.rejectedReason).toBeNull();
      expect((hocus as SpawnedHocus).logs()).not.toContain(
        '"ws_update_overlap"',
      );

      paragraphText(bob).insert(11, "d");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("some textbcd");
    },
    TIMEOUT_MS,
  );
});

/** The document name a frame is addressed to, or null. */
function frameName(data: unknown): string | null {
  try {
    const bytes =
      data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    if (bytes.length === 1) return null; // connection-level ping
    return decoding.readVarString(decoding.createDecoder(bytes));
  } catch {
    return null;
  }
}

describe("the unsent-clock check against a real Hocus (#457 review)", () => {
  for (const peerDeletes of [false, true])
    it(
      `the queue goes out on another document's frame and the socket drops before Bob's gets one: nothing re-issued (${peerDeletes ? "a peer deletes his text" : "no peer"})`,
      async () => {
        const { name, session, socket, bob, sessions } = await bobSession();
        // Another document on the shared socket (the tab list, another tab).
        const other = sessions.acquireCollabSession(crypto.randomUUID());
        await waitFor(() => other.provider.isSynced, "other synced");
        const before = bob.clientID;
        socket.disconnect();
        await waitFor(
          () => socket.status === WebSocketStatus.Disconnected,
          "Bob offline",
        );
        // Offline, honest typing: queued on the socket.
        paragraphText(bob).insert(9, "bc");
        // Bob's document opens, the other document's first frame flushes
        // the queue, and the socket drops before Bob's document gets one.
        const map = socket.configuration.providerMap;
        const hide = () => map.delete(session.provider.effectiveName);
        socket.on("open", hide);
        void socket.connect();
        const peer = await client(name);
        await waitFor(() => text(peer.document) === "some textbc", "landed");
        socket.off("open", hide);
        socket.disconnect();
        await waitFor(
          () => socket.status === WebSocketStatus.Disconnected,
          "dropped",
        );
        map.set(session.provider.effectiveName, session.provider);
        if (peerDeletes) {
          paragraphText(peer.document).delete(9, 2);
          await waitFor(() => !peer.hasUnsyncedChanges, "peer acked");
        }
        void socket.connect();
        const expected = peerDeletes ? "some text" : "some textbc";
        await waitFor(
          () =>
            session.provider.isSynced &&
            !session.provider.hasUnsyncedChanges &&
            text(bob) === expected,
          "Bob synced",
        );
        expect(bob.clientID).toBe(before);
        expect(await stored(name)).toBe(expected);
      },
      TIMEOUT_MS,
    );

  it(
    "text anchored on the re-issued clocks still reaches Bob after the re-issue",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      paragraphText(bob).insert(9, "b");
      paragraphText(bob).insert(10, "c");
      const attacker = await client(name);
      sendRaw(
        attacker,
        encodeUpdate([
          {
            client: before,
            clock: next,
            structs: [
              {
                kind: "item",
                origin: { client: before, clock: next - 1 },
                content: { k: "deleted", len: 2 },
              },
            ],
          },
          {
            client: 4242,
            clock: 0,
            structs: [
              {
                kind: "item",
                origin: { client: before, clock: next + 1 },
                content: { k: "string", s: "ZZ" },
              },
            ],
          },
        ]),
      );
      await waitFor(() => text(attacker.document).includes("ZZ"), "plant");
      void socket.connect();
      await waitFor(
        () =>
          bob.clientID !== before &&
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges &&
          text(bob).includes("ZZ"),
        "Bob recovered",
      );
      expect(bob.store.pendingStructs).toBeNull();
      expect(text(bob)).toBe(await stored(name));
      // Their order follows the fresh id, which is random.
      expect(["some textbcZZ", "some textZZbc"]).toContain(text(bob));
    },
    TIMEOUT_MS,
  );

  it(
    "the re-sync after a re-issue keeps the provider's count: never saved before the re-issued text lands (#458)",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      paragraphText(bob).insert(9, "b");
      paragraphText(bob).insert(10, "c");
      const mallory = await client(name);
      sendRaw(
        mallory,
        encodeUpdate([
          {
            client: before,
            clock: next,
            structs: [
              {
                kind: "item",
                origin: { client: before, clock: next - 1 },
                content: { k: "deleted", len: 2 },
              },
            ],
          },
        ]),
      );
      await waitFor(
        () => Y.getState(mallory.document.store, before) === next + 2,
        "plant",
      );
      // From the server's sync step 1 on, Bob's uplink stalls: the frames
      // the re-issue sends wait; the queued offline frames already went.
      const realSend = socket.send.bind(socket);
      const stalled: unknown[] = [];
      let stall = false;
      socket.send = (message: unknown) =>
        stall ? void stalled.push(message) : realSend(message);
      const incoming = socket as unknown as {
        emit: (event: string, ...args: unknown[]) => unknown;
      };
      const emit = incoming.emit.bind(socket);
      incoming.emit = (event: string, ...args: unknown[]) => {
        if (event === "message" && !stall) {
          const data = (args[0] as { data?: unknown } | undefined)?.data;
          if (frameName(data) === name) {
            const decoder = decoding.createDecoder(
              new Uint8Array(data as ArrayBuffer),
            );
            decoding.readVarString(decoder);
            if (
              decoding.readVarUint(decoder) === 0 &&
              decoding.readVarUint(decoder) === 0
            )
              stall = true;
          }
        }
        return emit(event, ...args);
      };
      let savedEarly = false;
      session.provider.on(
        "unsyncedChanges",
        ({ number }: { number: number }) => {
          if (stall && stalled.length > 0 && number === 0) savedEarly = true;
        },
      );
      void socket.connect();
      await waitFor(() => bob.clientID !== before && stall, "re-issued");
      // Every acknowledgement of what went before the stall arrives.
      await Bun.sleep(1_500);
      expect(await stored(name)).toBe("some text");
      expect(savedEarly).toBe(false);
      expect(session.provider.hasUnsyncedChanges).toBe(true);
      socket.send = realSend;
      incoming.emit = emit;
      for (const message of stalled.splice(0)) realSend(message);
      await waitFor(
        () =>
          !session.provider.hasUnsyncedChanges && text(bob) === "some textbc",
        "Bob saved",
      );
      expect(await stored(name)).toBe("some textbc");
    },
    TIMEOUT_MS,
  );
});

describe("a tab discarded while offline, against a real Hocus (#442)", () => {
  /** This browser's Web Locks: a discarded page's locks go with it. */
  const setLocks = (locks: unknown) =>
    Object.defineProperty(navigator, "locks", {
      value: locks,
      configurable: true,
    });

  /**
   * One tab's view of the device's Web Locks: its locks go when the tab
   * dies (`kill`), as a discarded or crashed page's do.
   */
  function tabLocks(shared: FakeLocks) {
    let kill = () => {};
    const killed = new Promise<void>((resolve) => {
      kill = resolve;
    });
    const view = {
      request(name: string, options: unknown, callback?: unknown) {
        const cb = (typeof options === "function" ? options : callback) as (
          lock: unknown,
        ) => unknown;
        const opts = typeof options === "function" ? {} : options;
        return shared.request(name, opts as LockOptions, (lock) =>
          lock === null ? cb(lock) : Promise.race([cb(lock), killed]),
        );
      },
    };
    return { view, kill };
  }

  /** A session of its own on `name`: another tab, or a page load. */
  async function tab(name: string) {
    const hocuspocus =
      await importUnmocked<HocuspocusModule>("@/lib/hocuspocus");
    mock.module("@/lib/hocuspocus", () => hocuspocus);
    const sessions = await importFresh<typeof import("@/lib/collab-session")>(
      "@/lib/collab-session",
    );
    const session = sessions.acquireCollabSession(name);
    const socket = hocuspocus.getSharedHocuspocusSocket();
    cleanups.push(() => {
      session.provider.destroy();
      socket.destroy();
    });
    return { session, sessions };
  }

  it(
    "text another tab saved in the copy, sent live by a tab that died before its own save, stays deleted after a reload (#472 review)",
    async () => {
      const backend = offline.createMemoryBackend();
      const shared = new FakeLocks();
      const lockA = tabLocks(shared);
      const storeA = new offline.LocalDocStore(backend, "ws.test");
      deviceStore = storeA;
      setLocks(lockA.view);
      // The dead tab writes nothing more from its death on.
      let deadPrefix: string | null = null;
      const restoreStorage = interceptStorageWrites((real, key, value) => {
        if (!deadPrefix || !key.startsWith(deadPrefix))
          real.setItem(key, value);
      });
      try {
        // Tab A: Bob's session, synced and saved.
        const { name, socket, bob, sessions } = await bobSession();
        await sessions.flushAllLocalCopies(true);

        // Tab B: the same document and device copy.
        deviceStore = new offline.LocalDocStore(backend, "ws.test");
        setLocks(tabLocks(shared).view);
        const b = await tab(name);
        await waitFor(
          () =>
            b.session.provider.isSynced && text(b.session.doc) === "some text",
          "tab B synced",
        );

        // Tab A types live, and dies before its debounced save (750 ms).
        storeA.save = (async () => undefined) as typeof storeA.save;
        paragraphText(bob).insert(9, "hello");
        deadPrefix = `tinydocy-sent/${bob.clientID}/`;
        await waitFor(
          () => text(b.session.doc) === "some texthello",
          "B has A's text",
        );
        lockA.kill();
        socket.destroy();
        // B saves the copy, which holds A's live text under A's id.
        await b.sessions.flushAllLocalCopies(true);
        deadPrefix = null;

        // A peer deletes A's text, for everyone.
        const peer = await client(name);
        await waitFor(() => text(peer.document) === "some texthello", "peer");
        paragraphText(peer.document).delete(9, 5);
        await waitFor(() => !peer.hasUnsyncedChanges, "peer acked");
        await waitFor(
          () => text(b.session.doc) === "some text",
          "B has the delete",
        );

        // Tab A reloads and takes its id in from the copy.
        deviceStore = new offline.LocalDocStore(backend, "ws.test");
        setLocks(tabLocks(shared).view);
        const reload = await tab(name);
        await waitFor(
          () =>
            reload.session.provider.isSynced &&
            !reload.session.provider.hasUnsyncedChanges,
          "reload synced",
        );
        await Bun.sleep(500);
        expect(text(reload.session.doc)).toBe("some text");
        expect(await stored(name)).toBe("some text");
      } finally {
        restoreStorage();
        setLocks(undefined);
        deviceStore = null;
        forgetSentClocks();
      }
    },
    TIMEOUT_MS,
  );

  /**
   * Tab A goes offline, types "hello" and saves it in the copy; tab B opens
   * the document, restores the copy (A holds its id's lock) and sends A's
   * text in its sync step 2; a peer deletes it.
   */
  async function relayedThenDeleted() {
    const backend = offline.createMemoryBackend();
    const shared = new FakeLocks();
    const lockA = tabLocks(shared);
    const storeA = new offline.LocalDocStore(backend, "ws.test");
    deviceStore = storeA;
    setLocks(lockA.view);
    const a = await bobSession();
    await a.sessions.flushAllLocalCopies(true);
    a.socket.disconnect();
    await waitFor(
      () => a.socket.status === WebSocketStatus.Disconnected,
      "A offline",
    );
    paragraphText(a.bob).insert(9, "hello");
    await a.sessions.flushAllLocalCopies(true);

    const storeB = new offline.LocalDocStore(backend, "ws.test");
    deviceStore = storeB;
    setLocks(tabLocks(shared).view);
    const b = await tab(a.name);
    const peer = await client(a.name);
    await waitFor(
      () => text(peer.document) === "some texthello",
      "B sent A's offline text",
    );
    return { a, b, peer, backend, shared, lockA, storeA, storeB };
  }

  /** The peer deletes A's text, and B gets the delete. */
  async function peerDeletes(
    peer: Provider,
    b: Awaited<ReturnType<typeof tab>>,
  ) {
    paragraphText(peer.document).delete(9, 5);
    await waitFor(() => !peer.hasUnsyncedChanges, "peer acked");
    await waitFor(
      () => text(b.session.doc) === "some text",
      "B has the delete",
    );
  }

  it(
    "offline text another tab sent from the copy, from a tab that died offline, stays deleted after a reload (#472 review)",
    async () => {
      try {
        const { a, b, peer, backend, shared, lockA, storeA, storeB } =
          await relayedThenDeleted();
        // A dies without ever reconnecting; B saves once more, then never.
        storeA.save = (async () => undefined) as typeof storeA.save;
        lockA.kill();
        a.socket.destroy();
        await b.sessions.flushAllLocalCopies(true);
        storeB.save = (async () => undefined) as typeof storeB.save;
        await peerDeletes(peer, b);

        // The next page load takes A's id in from the copy.
        deviceStore = new offline.LocalDocStore(backend, "ws.test");
        setLocks(tabLocks(shared).view);
        const reload = await tab(a.name);
        await waitFor(
          () =>
            reload.session.provider.isSynced &&
            !reload.session.provider.hasUnsyncedChanges,
          "reload synced",
        );
        await Bun.sleep(500);
        expect(text(reload.session.doc)).toBe("some text");
        expect(text(peer.document)).toBe("some text");
        expect(await stored(a.name)).toBe("some text");
      } finally {
        setLocks(undefined);
        deviceStore = null;
        forgetSentClocks();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "offline text another tab sent from the copy stays deleted when its own tab reconnects (#457's relay gap)",
    async () => {
      try {
        const { a, b, peer } = await relayedThenDeleted();
        await peerDeletes(peer, b);
        const before = a.bob.clientID;
        a.socket.connect();
        await waitFor(
          () =>
            a.session.provider.isSynced &&
            !a.session.provider.hasUnsyncedChanges &&
            text(a.bob) === "some text",
          "A rejoined",
        );
        await Bun.sleep(500);
        // Not re-issued: the peer's delete stays.
        expect(a.bob.clientID).toBe(before);
        expect(text(peer.document)).toBe("some text");
        expect(await stored(a.name)).toBe("some text");
      } finally {
        setLocks(undefined);
        deviceStore = null;
        forgetSentClocks();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "a plant at A's offline clocks is re-issued when a second tab restored A's copy and connected first (#472 review 3)",
    async () => {
      const backend = offline.createMemoryBackend();
      const shared = new FakeLocks();
      const lockA = tabLocks(shared);
      deviceStore = new offline.LocalDocStore(backend, "ws.test");
      setLocks(lockA.view);
      try {
        const a = await bobSession();
        const before = a.bob.clientID;
        const next = Y.getState(a.bob.store, before);
        await a.sessions.flushAllLocalCopies(true);
        a.socket.disconnect();
        await waitFor(
          () => a.socket.status === WebSocketStatus.Disconnected,
          "A offline",
        );
        paragraphText(a.bob).insert(9, "b");
        paragraphText(a.bob).insert(10, "c");
        await a.sessions.flushAllLocalCopies(true);
        // The plant, while A is offline.
        const attacker = await client(a.name);
        sendRaw(
          attacker,
          encodeUpdate([
            {
              client: before,
              clock: next,
              structs: [
                {
                  kind: "item",
                  origin: { client: before, clock: next - 1 },
                  content: { k: "deleted", len: 2 },
                },
              ],
            },
          ]),
        );
        await waitFor(
          () => Y.getState(attacker.document.store, before) === next + 2,
          "plant applied",
        );
        // Tab B: opens the document from the copy (A holds its id) and
        // connects first. Its step 2 carries nothing of A's id: the server
        // already holds those clocks (the plant).
        deviceStore = new offline.LocalDocStore(backend, "ws.test");
        setLocks(tabLocks(shared).view);
        const b = await tab(a.name);
        await waitFor(
          () =>
            b.session.provider.isSynced &&
            !b.session.provider.hasUnsyncedChanges,
          "B synced",
        );
        await Bun.sleep(200);
        // A reconnects.
        void a.socket.connect();
        await waitFor(
          () =>
            a.session.provider.isSynced &&
            !a.session.provider.hasUnsyncedChanges,
          "A rejoined",
        );
        await Bun.sleep(1500);
        expect(a.bob.clientID).not.toBe(before);
        expect(text(a.bob)).toBe("some textbc");
        expect(await stored(a.name)).toBe("some textbc");
      } finally {
        setLocks(undefined);
        deviceStore = null;
        forgetSentClocks();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "the next page load re-issues the earlier load's offline text at its first sync",
    async () => {
      deviceStore = new offline.LocalDocStore(
        offline.createMemoryBackend(),
        "ws.test",
      );
      setLocks(new FakeLocks());
      try {
        const { name, socket, bob, sessions } = await bobSession();
        const before = bob.clientID;
        const next = Y.getState(bob.store, before);
        await sessions.flushAllLocalCopies(true);
        socket.disconnect();
        await waitFor(
          () => socket.status === WebSocketStatus.Disconnected,
          "Bob offline",
        );
        paragraphText(bob).insert(9, "b");
        paragraphText(bob).insert(10, "c");
        await sessions.flushAllLocalCopies(true);
        // The tab is discarded: it never reconnects, and its locks go.
        setLocks(new FakeLocks());
        const attacker = await client(name);
        sendRaw(
          attacker,
          encodeUpdate([
            {
              client: before,
              clock: next,
              structs: [
                {
                  kind: "item",
                  origin: { client: before, clock: next - 1 },
                  content: { k: "deleted", len: 2 },
                },
              ],
            },
          ]),
        );
        await waitFor(
          () => Y.getState(attacker.document.store, before) === next + 2,
          "plant applied",
        );

        // The next page load: the device copy, and a socket of its own.
        const { session } = await tab(name);
        await waitFor(
          () =>
            session.provider.isSynced &&
            !session.provider.hasUnsyncedChanges &&
            text(session.doc) === "some textbc",
          "reload recovered",
        );
        expect(text(session.doc)).toBe("some textbc");
        expect(await stored(name)).toBe("some textbc");
        expect((hocus as SpawnedHocus).logs()).not.toContain(
          '"ws_update_overlap"',
        );
      } finally {
        setLocks(undefined);
        deviceStore = null;
        forgetSentClocks();
      }
    },
    TIMEOUT_MS,
  );
});

/**
 * From the first frame of Bob's carrying an update on, everything his
 * socket sends waits `ms`, in order: a slow mobile uplink, or a server
 * that stalls. Returns the restore.
 */
function slowUplink(
  socket: { send: (message: Uint8Array) => void },
  ms: number,
) {
  const send = socket.send.bind(socket);
  const waiting: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(timer);
    socket.send = send;
    for (const message of waiting.splice(0)) send(message);
  };
  socket.send = (message: Uint8Array) => {
    if (!timer) {
      const decoder = decoding.createDecoder(message);
      decoding.readVarString(decoder);
      const sync = decoding.readVarUint(decoder) === 0;
      if (!sync || decoding.readVarUint(decoder) === 0) return send(message);
      timer = setTimeout(release, ms);
    }
    waiting.push(message);
  };
  return release;
}

describe("held deletes against a real Hocus (#434 review)", () => {
  it(
    "deletes queued offline: their acknowledgements don't end the hold before the refusal",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      // Offline: two deletes, each a delete-only frame, then typing. The
      // provider resets its count on the reconnect, and the deletes'
      // acknowledgements bring it to 0 before the refusal arrives.
      paragraphText(bob).delete(8, 1);
      paragraphText(bob).delete(0, 1);
      paragraphText(bob).insert(0, "Hi ");
      expect(text(bob)).toBe("Hi ome tex");
      const attacker = await client(name);
      sendRaw(attacker, deletedTextPlant(attacker, before, 3));
      await waitFor(
        () => Y.getState(attacker.document.store, before) === next + 3,
        "plant applied",
      );
      void socket.connect();
      await waitFor(
        () =>
          bob.clientID !== before &&
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges,
        "Bob recovered",
      );
      expect(text(bob)).toBe("Hi ome tex");
      expect(await stored(name)).toBe("Hi ome tex");
      expect(session.rejectedReason).toBeNull();
    },
    TIMEOUT_MS,
  );

  it(
    "a slow uplink: the hold's wait runs out before the refusal, and nothing is applied",
    async () => {
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      const next = Y.getState(bob.store, before);
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      paragraphText(bob).insert(0, "Hi ");
      const attacker = await client(name);
      sendRaw(attacker, deletedTextPlant(attacker, before, 3));
      await waitFor(
        () => Y.getState(attacker.document.store, before) === next + 3,
        "plant applied",
      );
      // Past the 10 s wait for the re-send's check.
      const release = slowUplink(socket as never, HOLD_TIMEOUT_MS + 1_000);
      cleanups.push(release);
      void socket.connect();
      await waitFor(
        () =>
          bob.clientID !== before &&
          session.provider.isSynced &&
          !session.provider.hasUnsyncedChanges,
        "Bob recovered",
      );
      expect(text(bob)).toBe("Hi some text");
      expect(await stored(name)).toBe("Hi some text");
      expect(session.rejectedReason).toBeNull();
      expect((hocus as SpawnedHocus).logs()).toContain('"kind":"placement"');
    },
    TIMEOUT_MS,
  );
});

/**
 * Drops the sync-check echoes `socket` receives, as from a Hocus older
 * than #428, which ignores checks. Returns the restore.
 */
function dropEchoes(socket: {
  emit: (event: string, ...args: unknown[]) => unknown;
}) {
  const emit = socket.emit.bind(socket);
  const isEcho = (data: unknown) => {
    try {
      const decoder = decoding.createDecoder(
        new Uint8Array(data as ArrayBuffer),
      );
      decoding.readVarString(decoder);
      if (decoding.readVarUint(decoder) !== 5) return false;
      return parseSyncChecked(decoding.readVarString(decoder)) !== null;
    } catch {
      return false;
    }
  };
  socket.emit = (event: string, ...args: unknown[]) =>
    event === "message" && isEcho((args[0] as MessageEvent).data)
      ? undefined
      : emit(event, ...args);
  return () => {
    socket.emit = emit;
  };
}

/** The session's waits for an echo, `factor` times shorter. */
function shortWaits(factor: number) {
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms = 0,
    ...rest: unknown[]
  ) =>
    real(
      run,
      new Error().stack?.includes("overlap-verify") ? ms / factor : ms,
      ...rest,
    )) as never);
  return () => spy.mockRestore();
}

describe("a Hocus rolled back alone, older than #428 (#443)", () => {
  it(
    "it never echoes: Bob's session re-syncs, then applies the peer's delete as before #428, and isn't paused",
    async () => {
      cleanups.push(shortWaits(50));
      const { name, session, socket, bob } = await bobSession();
      const before = bob.clientID;
      cleanups.push(dropEchoes(socket as never));
      const peer = await client(name);
      // Bob's frame lands, but the socket drops before its acknowledgement.
      const restore = dropIncoming(socket as never);
      paragraphText(bob).insert(0, "Hi ");
      await waitFor(() => text(peer.document) === "Hi some text", "landed");
      socket.disconnect();
      await waitFor(
        () => socket.status === WebSocketStatus.Disconnected,
        "Bob offline",
      );
      restore();
      // A peer deletes his text while he's away.
      paragraphText(peer.document).delete(0, 3);
      await waitFor(() => !peer.hasUnsyncedChanges, "delete acked");
      void socket.connect();
      // Held while no echo comes, then applied once the server has answered
      // every re-sync without one.
      await waitFor(
        () => text(bob) === "some text" || session.rejectedReason !== null,
        "Bob caught up",
      );
      expect(session.rejectedReason).toBeNull();
      expect(text(bob)).toBe("some text");
      expect(bob.clientID).toBe(before);
      expect((hocus as SpawnedHocus).logs()).not.toContain("ws_update_overlap");
      // Still syncing.
      paragraphText(bob).insert(9, "!");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(await stored(name)).toBe("some text!");
      expect(session.rejectedReason).toBeNull();
    },
    TIMEOUT_MS,
  );
});
