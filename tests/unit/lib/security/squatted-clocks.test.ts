/**
 * Client ids aren't authenticated (#413, #414): anyone who reads a person's
 * client id and next clock (awareness and broadcasts show both) can aim at
 * clocks that person hasn't written yet.
 *
 * - #413: a delete set over those clocks waits in Yjs's `pendingDs` and
 *   deletes the person's keystrokes as they land. The server trims pending
 *   deletes to the clocks its pending structs hold (`pending-deletes.ts`).
 * - #414: a struct planted there makes every update of theirs overlap. A
 *   pending plant is cut and their update lands; an integrated one refuses
 *   it with a hint, and their session re-issues its clocks from there under
 *   a fresh client id (`overlap-recovery.ts`).
 *
 * Each test runs the real guard in front of a server document, with a
 * connected viewer that gets every broadcast, as Hocus sends them.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  bindLocalCopy,
  createMemoryBackend,
  GIVEN_UP,
  LocalDocStore,
} from "@/lib/offline/local-doc-store";
import {
  absorbSentClocks,
  forgetSentClocks,
  readSentClock,
  sentClockWriters,
  writeSentClock,
} from "@/lib/offline/sent-record";
import {
  DocumentGuard,
  inspectUpdate,
  SYNC_CHECKS_PER_MINUTE,
} from "@/lib/security/hocus-document-guard";
import { trimPendingDeletes } from "@/lib/security/pending-deletes";
import { encodeStateWithoutPending } from "@/lib/security/sync-step2-pending";
import {
  type AcknowledgedClocks,
  acknowledge,
  claimClientId,
  deviceClocks,
} from "@/lib/sync/acknowledged-clocks";
import { ClientLocks } from "@/lib/sync/client-locks";
import {
  HOLD_RESYNCS,
  HOLD_TIMEOUT_MS,
  splitDeletes,
} from "@/lib/sync/held-deletes";
import {
  encodeOverlapHint,
  followClientId,
  type OverlapHint,
  parseOverlapHint,
} from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import {
  squattedClock,
  unverifiedRuns,
  unverifiedUpdate,
  verifyOnSync,
} from "@/lib/sync/overlap-verify";
import { unsentHeld } from "@/lib/sync/sent-clocks";
import {
  encodeSyncCheck,
  encodeSyncChecked,
  parseSyncCheck,
  SYNC_CHECK_MAX_PAYLOAD,
  syncCheckNonce,
} from "@/lib/sync/sync-check";
import type { LocksLike } from "@/lib/web-locks";
import {
  captured,
  clientOf,
  compareFreshClient,
  FUZZ_DOCUMENT,
  fuzzBase,
  paragraphText,
  syncFrame,
} from "@/tests/helpers/pending-overlap-fuzz";
import { type Content, encodeUpdate } from "@/tests/helpers/raw-yjs-update";
import { interceptStorageWrites } from "@/tests/helpers/storage-writes";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

const BOB = 3001;
const ATTACKER = 3002;
const NOBODY = 3003;
const LATE = 3004;

type Sent = "ok" | string;

/** The guard in front of a server document, a viewer, and the logs. */
async function hub(
  state: Uint8Array = fuzzBase(),
  load?: (doc: Y.Doc) => void,
) {
  const events: Record<string, unknown>[] = [];
  const warn = spyOn(console, "warn").mockImplementation((line: unknown) => {
    events.push(JSON.parse(String(line)));
  });
  const server = new Y.Doc();
  server.clientID = 99;
  Y.applyUpdate(server, state);
  load?.(server);
  const guard = new DocumentGuard({
    maxDocumentBytes: () => 1e9,
    maxAwarenessStateBytes: 4096,
  });
  await guard.afterLoadDocument({
    document: server,
    documentName: FUZZ_DOCUMENT,
  } as never);
  const viewer = new Y.Doc();
  Y.applyUpdate(viewer, encodeStateWithoutPending(server));
  server.on("update", (update: Uint8Array) => Y.applyUpdate(viewer, update));
  /**
   * The sessions' broadcasts, as Hocus sends them (`BROADCAST_FLUSH_OPTIONS`):
   * merged at the end of the turn, or at once by `flush()` (the guard's
   * answer to a sync check), while stateless frames go out at once.
   */
  const listeners = new Set<(update: Uint8Array) => void>();
  let queued: Uint8Array[] = [];
  let turn: ReturnType<typeof setImmediate> | null = null;
  const flush = () => {
    if (turn) clearImmediate(turn);
    turn = null;
    if (queued.length === 0) return;
    const update = Y.mergeUpdates(queued);
    queued = [];
    for (const listener of [...listeners]) listener(update);
  };
  server.on("update", (update: Uint8Array) => {
    queued.push(update);
    turn ??= setImmediate(flush);
  });
  Object.assign(server, { flush });
  const hints: OverlapHint[] = [];
  /**
   * A connection of its own; `send` makes a fresh one unless given one.
   * `stateless` gets what the server sends it alone (hints, echoes).
   */
  const connect = (stateless?: (payload: string) => void) => ({
    request: { headers: new Headers() },
    sendStateless: (payload: string) => {
      const hint = parseOverlapHint(payload);
      if (hint) hints.push(hint);
      stateless?.(payload);
    },
  });
  /** A frame other than an update (a stateless one), through the guard. */
  const frame = async (
    bytes: Uint8Array,
    connection: ReturnType<typeof connect>,
  ): Promise<Sent> => {
    try {
      await guard.beforeHandleMessage({
        documentName: FUZZ_DOCUMENT,
        update: bytes,
        requestHeaders: new Headers(),
        document: server,
        connection,
      } as never);
      return "ok";
    } catch (error) {
      return (error as { reason?: string }).reason ?? String(error);
    }
  };
  const send = async (
    update: Uint8Array,
    connection = connect(),
  ): Promise<Sent> => {
    try {
      await guard.beforeHandleMessage({
        documentName: FUZZ_DOCUMENT,
        update: syncFrame(FUZZ_DOCUMENT, update),
        requestHeaders: new Headers(),
        document: server,
        connection,
      } as never);
    } catch (error) {
      return (error as { reason?: string }).reason ?? String(error);
    }
    // As Hocus applies it.
    Y.applyUpdate(server, update, { source: "connection", connection });
    return "ok";
  };
  /** A client's sync step 2 against the server's vector, then the reply. */
  const sync = async (client: Y.Doc): Promise<Sent> => {
    const result = await send(
      Y.encodeStateAsUpdate(client, Y.encodeStateVector(server)),
    );
    if (result === "ok")
      Y.applyUpdate(
        client,
        encodeStateWithoutPending(server, Y.encodeStateVector(client)),
      );
    return result;
  };
  /**
   * A reconnect as a session makes it: its sync step 2, the server's
   * reply, then the re-send of what the server took past `acknowledged`.
   */
  const reconnect = async (
    client: Y.Doc,
    acknowledged: AcknowledgedClocks = new Map(),
  ): Promise<Sent> => {
    const vector = Y.decodeStateVector(Y.encodeStateVector(server));
    const synced = await sync(client);
    if (synced !== "ok") return synced;
    const again = unverifiedUpdate(client, vector, acknowledged);
    return again ? send(again) : "ok";
  };
  const logged = (event: string) => events.filter((e) => e.event === event);
  return {
    server,
    viewer,
    send,
    frame,
    connect,
    sync,
    reconnect,
    hints,
    logged,
    /** Ends the turn: the queued broadcasts go out. */
    endTurn: flush,
    /** Gets every broadcast; the returned function stops it. */
    onBroadcast(listener: (update: Uint8Array) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    done: () => warn.mockRestore(),
  };
}

const text = (doc: Y.Doc) => paragraphText(doc).toString();

/**
 * Bob's predicted anchor for the clock after his first keystroke at the end
 * of "some text": his own last clock, and the right origin he typed before.
 */
function predictedAnchor(clock: number) {
  const bob = clientOf(BOB, fuzzBase());
  const first = Y.decodeUpdate(
    captured(bob, () => paragraphText(bob).insert(9, "a")),
  ).structs[0] as Y.Item;
  return {
    origin: { client: BOB, clock: clock - 1 },
    ...(first.rightOrigin
      ? {
          rightOrigin: {
            client: first.rightOrigin.client,
            clock: first.rightOrigin.clock,
          },
        }
      : {}),
  };
}

/**
 * A session's provider as `verifyOnSync` sees it: received updates go
 * through its `message` event, then into the document; what it sends (its
 * own edits, and what the check sends) goes to `deliver`, in order.
 */
function session(doc: Y.Doc, deliver: (update: Uint8Array) => Promise<Sent>) {
  const handlers = new Set<(event: unknown) => void>();
  let queue: Promise<unknown> = Promise.resolve();
  const results: Sent[] = [];
  const out = (update: Uint8Array) => {
    queue = queue.then(async () => results.push(await deliver(update)));
  };
  const provider = {
    isAttached: true,
    isSynced: true,
    effectiveName: FUZZ_DOCUMENT,
    awareness: new Awareness(doc),
    incrementUnsyncedChanges() {},
    on(event: string, handler: (event: unknown) => void) {
      if (event === "message") handlers.add(handler);
    },
    off(_event: string, handler: (event: unknown) => void) {
      handlers.delete(handler);
    },
    send(_message: unknown, { update }: { update: Uint8Array }) {
      out(update);
    },
  };
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== provider) out(update);
  });
  const acknowledged: AcknowledgedClocks = new Map();
  const stop = verifyOnSync(provider as never, doc, acknowledged);
  return {
    acknowledged,
    results,
    /** Everything sent so far has been handled. */
    flushed: () => queue,
    /** An update from the server, as the provider handles one. */
    receive(update: Uint8Array) {
      const data = syncFrame(FUZZ_DOCUMENT, update);
      for (const handler of handlers) handler({ event: { data } });
      Y.applyUpdate(doc, update, provider);
    },
    stop: () => {
      stop();
      provider.awareness.destroy();
    },
  };
}

/** A copy of `state` writing under `clientID`, as a squatter's would. */
function squatter(clientID: number, state: Uint8Array): Y.Doc {
  const doc = clientOf(ATTACKER, state);
  doc.clientID = clientID;
  return doc;
}

/** A tab's device locks; `null`: a browser without Web Locks. */
const tabLocks = (device: LocksLike | null) =>
  new ClientLocks(FUZZ_DOCUMENT, device);

/** A lock manager that rejects every request (a blocked or broken one). */
const rejectingLocks: LocksLike = {
  request: () =>
    Promise.reject(new DOMException("blocked", "SecurityError")) as never,
};

/** A lock manager whose requests never settle. */
const hungLocks: LocksLike = {
  request: () => new Promise<never>(() => {}),
};

/**
 * A page load: Bob types "a", the server acknowledges, then he types
 * `offline` while offline and the tab is discarded (its locks go with it),
 * the edits only in the device copy. `legacy`: a copy saved before #422,
 * with no client clocks.
 */
async function discardedLoad(
  store: LocalDocStore,
  device: LocksLike | null,
  send: (update: Uint8Array) => Promise<Sent>,
  offline: string,
  legacy = false,
) {
  const bob = clientOf(BOB, fuzzBase());
  const acknowledged: AcknowledgedClocks = new Map();
  const locks = tabLocks(device);
  const binding = bindLocalCopy(bob, FUZZ_DOCUMENT, store, {
    clientClocks: legacy ? undefined : deviceClocks(bob, acknowledged, locks),
  });
  await binding.hydrated;
  expect(
    await send(captured(bob, () => paragraphText(bob).insert(9, "a"))),
  ).toBe("ok");
  acknowledge(bob, acknowledged);
  paragraphText(bob).insert(10, offline);
  await binding.flush();
  binding.destroy();
  locks.release();
}

/** Page loads restoring the device copy together, under `ids`. */
async function restoredTabs(
  store: LocalDocStore,
  device: LocksLike | null,
  ids: number[],
) {
  const tabs = ids.map((id) => {
    const doc = new Y.Doc();
    doc.clientID = id;
    const acknowledged: AcknowledgedClocks = new Map();
    const binding = bindLocalCopy(doc, FUZZ_DOCUMENT, store, {
      clientClocks: deviceClocks(doc, acknowledged, tabLocks(device)),
    });
    return { doc, acknowledged, binding };
  });
  for (const tab of tabs) {
    expect(await tab.binding.hydrated).toBe(true);
    tab.binding.destroy();
  }
  return tabs;
}

/**
 * The frame Hocuspocus broadcasts as it loads a document: the update event
 * of applying the stored state. Unlike `encodeStateAsUpdate`, its delete
 * set never names collected structs.
 */
function loadBroadcast(server: Y.Doc): Uint8Array {
  const loading = new Y.Doc();
  const frames: Uint8Array[] = [];
  loading.on("update", (update: Uint8Array) => frames.push(update));
  Y.applyUpdate(loading, Y.encodeStateAsUpdate(server));
  loading.destroy();
  return Y.mergeUpdates(frames);
}

/** A block Bob's earlier page load writes, with its text at the bottom. */
const BLOCKS: [string, (text: Y.XmlText) => Y.XmlElement][] = [
  [
    "a paragraph",
    (text) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [text]);
      return paragraph;
    },
  ],
  [
    "a list item's paragraph",
    (text) => {
      const list = new Y.XmlElement("bulletList");
      const item = new Y.XmlElement("listItem");
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [text]);
      item.insert(0, [paragraph]);
      list.insert(0, [item]);
      return list;
    },
  ],
  [
    "a table cell's paragraph",
    (text) => {
      const table = new Y.XmlElement("table");
      const row = new Y.XmlElement("tableRow");
      const cell = new Y.XmlElement("tableCell");
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [text]);
      cell.insert(0, [paragraph]);
      row.insert(0, [cell]);
      table.insert(0, [row]);
      return table;
    },
  ],
];

describe("pending deletes over clocks nobody has sent (#413)", () => {
  it("delete nothing their owner types later", async () => {
    // Plain Yjs: the delete waits, then takes Bob's keystrokes.
    const plain = clientOf(99, fuzzBase());
    Y.applyUpdate(
      plain,
      encodeUpdate([], [{ client: BOB, ranges: [[0, 10]] }]),
    );
    const bob = clientOf(BOB, fuzzBase());
    Y.applyUpdate(
      plain,
      captured(bob, () => paragraphText(bob).insert(0, "Hi ")),
    );
    expect(text(plain)).toBe("some text");

    const { server, viewer, send, logged, done } = await hub();
    try {
      const forged = encodeUpdate([], [{ client: BOB, ranges: [[0, 10]] }]);
      expect(await send(forged)).toBe("ok");
      expect(server.store.pendingDs).toBeNull();
      expect(logged("pending_deletes_trimmed")).toMatchObject([
        { trimmed: 10, phase: "update" },
      ]);
      const victim = clientOf(BOB, fuzzBase());
      expect(
        await send(
          captured(victim, () => paragraphText(victim).insert(0, "Hi ")),
        ),
      ).toBe("ok");
      expect(text(server)).toBe("Hi some text");
      expect(text(viewer)).toBe("Hi some text");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("keep an offline re-send's deletes over its own structs", async () => {
    const { server, viewer, sync, logged, done } = await hub();
    try {
      // Typed and partly deleted offline under an earlier session's id,
      // then re-sent from the device copy under a new one.
      const earlier = clientOf(BOB, fuzzBase());
      paragraphText(earlier).insert(0, "abc ");
      paragraphText(earlier).delete(1, 1);
      const resumed = clientOf(BOB + 100, Y.encodeStateAsUpdate(earlier));
      expect(await sync(resumed)).toBe("ok");
      expect(text(server)).toBe("ac some text");
      expect(text(viewer)).toBe("ac some text");
      expect(logged("pending_deletes_trimmed")).toEqual([]);
    } finally {
      done();
    }
  });

  it("keep deletes over pending structs until they land", async () => {
    // A restart lost Alice's paragraph. Bob, who has it, types and deletes
    // in it: his update waits for the paragraph, deletes and all.
    const stored = fuzzBase();
    const alice = clientOf(22, stored);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("lost")]);
    const lost = captured(alice, () =>
      alice.getXmlFragment("default").push([paragraph]),
    );
    const bob = clientOf(BOB, Y.encodeStateAsUpdate(alice));
    const inLost = () =>
      (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
    const typed = captured(bob, () => {
      inLost().insert(4, " xyz");
      inLost().delete(5, 1);
    });
    const { server, send, logged, done } = await hub(stored);
    try {
      expect(await send(typed)).toBe("ok");
      expect(server.store.pendingStructs).not.toBeNull();
      expect(server.store.pendingDs).not.toBeNull();
      expect(await send(lost)).toBe("ok");
      expect(server.getXmlFragment("default").get(2)?.toString()).toBe(
        "<paragraph>lost yz</paragraph>",
      );
      expect(server.store.pendingDs).toBeNull();
      expect(logged("pending_deletes_trimmed")).toEqual([]);
    } finally {
      done();
    }
  });

  it("are trimmed from a stored state when it loads", async () => {
    const poisoned = clientOf(99, fuzzBase());
    Y.applyUpdate(
      poisoned,
      encodeUpdate([], [{ client: BOB, ranges: [[0, 10]] }]),
    );
    expect(poisoned.store.pendingDs).not.toBeNull();
    const { server, send, logged, done } = await hub(
      Y.encodeStateAsUpdate(poisoned),
    );
    try {
      expect(server.store.pendingDs).toBeNull();
      expect(logged("pending_deletes_trimmed")).toMatchObject([
        { phase: "load", trimmed: 10 },
      ]);
      const victim = clientOf(BOB, fuzzBase());
      expect(
        await send(
          captured(victim, () => paragraphText(victim).insert(0, "Hi ")),
        ),
      ).toBe("ok");
      expect(text(server)).toBe("Hi some text");
    } finally {
      done();
    }
  });

  it("go with a planted pending struct when it is cut", async () => {
    const { server, viewer, send, done } = await hub();
    try {
      // A struct at Bob's next clock under a parent nobody sends, and a
      // delete over it: the delete is "honest" while the struct waits.
      const planted = encodeUpdate(
        [
          {
            client: BOB,
            clock: 0,
            structs: [
              {
                kind: "item",
                parent: { client: NOBODY, clock: 0 },
                content: { k: "string", s: "zzzzz" },
              },
            ],
          },
        ],
        [{ client: BOB, ranges: [[0, 5]] }],
      );
      expect(await send(planted)).toBe("ok");
      expect(server.store.pendingDs).not.toBeNull();
      const victim = clientOf(BOB, fuzzBase());
      expect(
        await send(
          captured(victim, () => paragraphText(victim).insert(0, "Hi ")),
        ),
      ).toBe("ok");
      expect(text(server)).toBe("Hi some text");
      expect(text(viewer)).toBe("Hi some text");
      expect(server.store.pendingStructs).toBeNull();
      expect(server.store.pendingDs).toBeNull();
    } finally {
      done();
    }
  });

  for (const content of [
    { k: "deleted", len: 1 } as const,
    { k: "string", s: "b" } as const,
  ])
    it(`go with a pending plant that matches the owner's write (${content.k})`, async () => {
      // A struct at Bob's second clock, waiting on his first, anchored
      // where he'll type next, and a delete over it. Deleted content agrees
      // with anything; a guessed "b" is the very same struct.
      const { server, viewer, send, logged, done } = await hub();
      try {
        const planted = encodeUpdate(
          [
            {
              client: BOB,
              clock: 1,
              structs: [{ kind: "item", ...predictedAnchor(1), content }],
            },
          ],
          [{ client: BOB, ranges: [[1, 1]] }],
        );
        expect(await send(planted)).toBe("ok");
        expect(server.store.pendingDs).not.toBeNull();
        const bob = clientOf(BOB, fuzzBase());
        expect(
          await send(captured(bob, () => paragraphText(bob).insert(9, "ab"))),
        ).toBe("ok");
        for (const doc of [server, viewer, bob])
          expect(text(doc)).toBe("some textab");
        expect(server.store.pendingStructs).toBeNull();
        expect(server.store.pendingDs).toBeNull();
        expect(compareFreshClient(server)).toBe("same");
        expect(logged("pending_deletes_trimmed")).toMatchObject([
          { phase: "update", trimmed: 1 },
        ]);
        // The deleted plant is cut; the exact repeat is kept and skipped.
        expect(logged("update_overlap_cut")).toMatchObject(
          content.k === "deleted" ? [{ kind: "deleted", dropped: 1 }] : [],
        );
      } finally {
        done();
      }
    });

  it("go with a deleted plant at the start of the owner's own pending write", async () => {
    // Bob types in a paragraph the server lost, so his write waits too. A
    // plant at his first clock, as he places it but deleted, would win
    // Yjs's merge of the pending updates and delete his text on arrival.
    const stored = fuzzBase();
    const alice = clientOf(22, stored);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("lost")]);
    const lost = captured(alice, () =>
      alice.getXmlFragment("default").push([paragraph]),
    );
    const bob = clientOf(BOB, Y.encodeStateAsUpdate(alice));
    const inLost = () =>
      (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
    const typed = captured(bob, () => inLost().insert(4, " more"));
    const first = Y.decodeUpdate(typed).structs[0] as Y.Item;
    const { server, viewer, send, done } = await hub(stored);
    try {
      const planted = encodeUpdate([
        {
          client: BOB,
          clock: 0,
          structs: [
            {
              kind: "item",
              origin: {
                client: first.origin?.client as number,
                clock: first.origin?.clock as number,
              },
              content: { k: "deleted", len: 5 },
            },
          ],
        },
      ]);
      expect(await send(planted)).toBe("ok");
      expect(await send(typed)).toBe("ok");
      expect(await send(lost)).toBe("ok");
      for (const doc of [server, viewer])
        expect(doc.getXmlFragment("default").get(2)?.toString()).toBe(
          "<paragraph>lost more</paragraph>",
        );
      expect(server.store.pendingStructs).toBeNull();
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("keep an honest re-send's own deletes over its pending structs", async () => {
    // Bob typed and deleted in a paragraph the server lost: pending. He
    // reconnects and re-sends it all, the paragraph too: the server drops
    // its copy of his delete, and his re-send brings it back.
    const stored = fuzzBase();
    const alice = clientOf(22, stored);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("lost")]);
    const lost = captured(alice, () =>
      alice.getXmlFragment("default").push([paragraph]),
    );
    const bob = clientOf(BOB, Y.encodeStateAsUpdate(alice));
    const inLost = () =>
      (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
    const { server, send, sync, done } = await hub(stored);
    try {
      expect(
        await send(
          captured(bob, () => {
            inLost().insert(4, " xyz");
            inLost().delete(5, 1);
          }),
        ),
      ).toBe("ok");
      expect(server.store.pendingDs).not.toBeNull();
      expect(await sync(bob)).toBe("ok");
      expect(server.getXmlFragment("default").get(2)?.toString()).toBe(
        "<paragraph>lost yz</paragraph>",
      );
      expect(server.store.pendingStructs).toBeNull();
      expect(server.store.pendingDs).toBeNull();
      expect(await send(lost)).toBe("ok");
    } finally {
      done();
    }
  });

  it("costs nothing to check again while nothing changed", () => {
    const doc = clientOf(99, fuzzBase());
    expect(trimPendingDeletes(doc)).toBe(0);
    Y.applyUpdate(doc, encodeUpdate([], [{ client: BOB, ranges: [[0, 2]] }]));
    // Yjs's own apply leaves it; the trim drops it once.
    expect(doc.store.pendingDs).not.toBeNull();
    expect(trimPendingDeletes(doc)).toBe(2);
    expect(trimPendingDeletes(doc)).toBe(0);
  });
});

describe("a struct planted at someone's next clock (#414)", () => {
  it("pending: is cut, and their update lands", async () => {
    const { server, viewer, send, logged, hints, done } = await hub();
    try {
      const planted = encodeUpdate([
        {
          client: BOB,
          clock: 0,
          structs: [
            {
              kind: "item",
              parent: { client: NOBODY, clock: 0 },
              content: { k: "string", s: "ZZ" },
            },
          ],
        },
      ]);
      expect(await send(planted)).toBe("ok");
      const bob = clientOf(BOB, fuzzBase());
      for (const typed of ["H", "i", " "])
        expect(
          await send(
            captured(bob, () =>
              paragraphText(bob).insert(text(bob).indexOf("some"), typed),
            ),
          ),
        ).toBe("ok");
      expect(text(server)).toBe("Hi some text");
      expect(text(viewer)).toBe("Hi some text");
      expect(server.store.pendingStructs).toBeNull();
      expect(compareFreshClient(server)).toBe("same");
      expect(logged("update_overlap_cut")).toMatchObject([{ dropped: 2 }]);
      expect(hints).toEqual([]);
    } finally {
      done();
    }
  });

  it("integrated: refused with a hint, re-issued under a fresh id, converges", async () => {
    const { server, viewer, send, sync, hints, done } = await hub();
    try {
      // Bob types while the squatter's struct is on its way to him.
      const bob = clientOf(BOB, fuzzBase());
      const typed = captured(bob, () => paragraphText(bob).insert(0, "Hi "));
      const attacker = squatter(BOB, fuzzBase());
      const planted = captured(attacker, () =>
        paragraphText(attacker).insert(9, "ZZ"),
      );
      expect(await send(planted)).toBe("ok");
      expect(text(server)).toBe("some textZZ");
      // Bob already has his own clock 0: Yjs skips the broadcast.
      Y.applyUpdate(bob, planted);
      expect(text(bob)).toBe("Hi some text");

      expect(await send(typed)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 0 }]);
      // Without the re-issue, the retry lands past the planted clocks and
      // the server and Bob disagree (the #414 report).
      const plainRetry = clientOf(BOB, Y.encodeStateAsUpdate(bob));
      plainRetry.clientID = BOB;
      expect(
        inspectUpdate(
          Y.encodeStateAsUpdate(plainRetry, Y.encodeStateVector(server)),
          { document: server },
        )?.overlap,
      ).toBe(false);

      const next = reissueClocks(bob, hints[0]);
      expect(next).not.toBeNull();
      expect(bob.clientID).toBe(next as number);
      expect(text(bob)).toBe("Hi some text");
      expect(await sync(bob)).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("Hi some text");
      expect(compareFreshClient(server)).toBe("same");

      // Bob keeps typing, under the fresh id.
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(3, "all "))),
      ).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("Hi all some text");
    } finally {
      done();
    }
  });

  it("offline: a reconnect skipping the squat re-sends it, then re-issues", async () => {
    const { server, viewer, send, reconnect, hints, done } = await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      // Offline: a typo fixed, and a paragraph of its own.
      paragraphText(bob).insert(0, "Hix ");
      paragraphText(bob).delete(2, 1);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("more")]);
      bob.getXmlFragment("default").push([paragraph]);
      const attacker = squatter(BOB, fuzzBase());
      expect(
        await send(
          captured(attacker, () => paragraphText(attacker).insert(9, "Z")),
        ),
      ).toBe("ok");
      // The sync step 2 starts past the planted clock and lands; the
      // re-send of Bob's own clocks from his last acknowledgement doesn't.
      const acknowledged: AcknowledgedClocks = new Map();
      expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 0 }]);
      reissueClocks(bob, hints[0], { acknowledged });
      // The rejoin re-sends nothing it gave up.
      expect(await reconnect(bob, acknowledged)).toBe("ok");
      const expected =
        '<heading level="1">Title</heading><paragraph>Hi some text</paragraph><paragraph>more</paragraph>';
      for (const doc of [server, viewer, bob])
        expect(doc.getXmlFragment("default").toString()).toBe(expected);
      expect(compareFreshClient(server)).toBe("same");

      // Bob types next to his moved run, at its start and right after it:
      // nothing he writes points at the squatted ids, which name the
      // squatter's items (and his landed frames) at the end on the server.
      for (const [at, typed] of [
        [0, ">"],
        [4, "all "],
      ] as const)
        expect(
          await send(captured(bob, () => paragraphText(bob).insert(at, typed))),
        ).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe(">Hi all some text");
    } finally {
      done();
    }
  });

  it("integrated with the owner's placement: refused for its content", async () => {
    const { server, viewer, send, reconnect, hints, logged, done } =
      await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "a"))),
      ).toBe("ok");
      acknowledge(bob, acknowledged);
      // Planted where Bob types next, as he would place it.
      const planted = encodeUpdate([
        {
          client: BOB,
          clock: 1,
          structs: [
            {
              kind: "item",
              ...predictedAnchor(1),
              content: { k: "string", s: "ZZ" },
            },
          ],
        },
      ]);
      expect(await send(planted)).toBe("ok");
      // Live, before the broadcast reaches him: refused, with a hint.
      const typed = captured(bob, () => paragraphText(bob).insert(10, "b"));
      expect(await send(typed)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 1 }]);
      expect(logged("ws_update_overlap")).toMatchObject([{ kind: "content" }]);
      // Offline instead: the reconnect's re-send is refused the same way.
      paragraphText(bob).insert(11, "c");
      hints.length = 0;
      expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 1 }]);

      reissueClocks(bob, hints[0], { acknowledged });
      expect(await reconnect(bob, acknowledged)).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("some textabc");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("integrated with the owner's placement, deleted: the session catches it", async () => {
    const { server, viewer, send, done } = await hub();
    const broadcasts: Uint8Array[] = [];
    server.on("update", (update: Uint8Array) => broadcasts.push(update));
    const bob = clientOf(BOB, fuzzBase());
    const live = session(bob, send);
    try {
      paragraphText(bob).insert(9, "a");
      await live.flushed();
      acknowledge(bob, live.acknowledged);
      // The echo of his own frame is his: nothing happens.
      for (const update of broadcasts.splice(0)) live.receive(update);
      expect(bob.clientID).toBe(BOB);

      // Deleted content agrees with anything: the server can't tell.
      const planted = encodeUpdate([
        {
          client: BOB,
          clock: 1,
          structs: [
            {
              kind: "item",
              ...predictedAnchor(1),
              content: { k: "deleted", len: 2 },
            },
          ],
        },
      ]);
      expect(await send(planted)).toBe("ok");
      const plant = broadcasts.splice(0);
      // Bob types before the broadcast reaches him; the server skips both.
      paragraphText(bob).insert(10, "b");
      paragraphText(bob).insert(11, "c");
      await live.flushed();
      expect(live.results).toEqual(["ok", "ok", "ok"]);
      expect(text(server)).toBe("some texta");

      // The broadcast: his clocks hold someone else's deleted items. He
      // moves his own to a fresh id before Yjs applies it, and deletes the
      // squatted clocks on the server.
      for (const update of plant) live.receive(update);
      await live.flushed();
      expect(bob.clientID).not.toBe(BOB);
      expect(live.results.slice(3)).toEqual(["ok", "ok"]);
      for (const update of broadcasts.splice(0)) live.receive(update);
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("some textabc");
      expect(compareFreshClient(server)).toBe("same");

      // Bob keeps typing, under the fresh id.
      paragraphText(bob).insert(12, "d");
      await live.flushed();
      for (const update of broadcasts.splice(0)) live.receive(update);
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("some textabcd");
    } finally {
      live.stop();
      done();
    }
  });

  it("a session's own echoes, also after it deleted them, are its own", () => {
    const bob = clientOf(BOB, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    const typed = captured(bob, () => paragraphText(bob).insert(9, "ab"));
    const split = captured(bob, () => paragraphText(bob).insert(10, "-"));
    paragraphText(bob).delete(9, 2);
    expect(text(bob)).toBe("some textb");
    for (const echo of [typed, split, Y.encodeStateAsUpdate(bob)])
      expect(squattedClock(bob, echo, acknowledged)).toBeNull();
    // Someone else's id: the header says so, nothing is decoded.
    const carol = clientOf(ATTACKER, fuzzBase());
    expect(
      squattedClock(
        bob,
        captured(carol, () => paragraphText(carol).insert(0, "x")),
        acknowledged,
      ),
    ).toBeNull();
    // A live struct over his deleted one is someone else's only if it
    // isn't placed as his was.
    const moved = encodeUpdate([
      {
        client: BOB,
        clock: 0,
        structs: [
          {
            kind: "item",
            origin: { client: NOBODY, clock: 0 },
            content: { k: "string", s: "ab" },
          },
        ],
      },
    ]);
    expect(squattedClock(bob, moved, acknowledged)).toEqual({
      client: BOB,
      clock: 0,
    });
  });

  it("a plant sent with the attacker's own structs, in one update, is still caught", () => {
    const bob = clientOf(BOB, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    captured(bob, () => paragraphText(bob).insert(9, "ab"));
    const item = (s: string) => ({
      kind: "item" as const,
      origin: { client: NOBODY, clock: 0 },
      content: { k: "string" as const, s },
    });
    // Two client blocks: the header check can't rule it out.
    const mixed = encodeUpdate([
      { client: ATTACKER, clock: 0, structs: [item("x")] },
      { client: BOB, clock: 0, structs: [item("ab")] },
    ]);
    expect(squattedClock(bob, mixed, acknowledged)).toEqual({
      client: BOB,
      clock: 0,
    });
  });

  it("the re-send stops at the server's clocks", async () => {
    const { server, send, hints, done } = await hub();
    try {
      // Bob writes a paragraph; the server acknowledges it.
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("a")]);
      expect(
        await send(
          captured(bob, () => bob.getXmlFragment("default").push([paragraph])),
        ),
      ).toBe("ok");
      acknowledge(bob, acknowledged);
      const inside = () =>
        (bob.getXmlFragment("default").get(2) as Y.XmlElement).get(
          0,
        ) as Y.XmlText;
      // "b" lands unacknowledged; Carol deletes the paragraph, which
      // collects it; Bob, offline, types "c": one item "abc" on his side.
      expect(await send(captured(bob, () => inside().insert(1, "b")))).toBe(
        "ok",
      );
      const carol = clientOf(ATTACKER, Y.encodeStateAsUpdate(server));
      expect(
        await send(
          captured(carol, () => carol.getXmlFragment("default").delete(2, 1)),
        ),
      ).toBe("ok");
      inside().insert(2, "c");
      const again = unverifiedUpdate(
        bob,
        Y.decodeStateVector(Y.encodeStateVector(server)),
        acknowledged,
      );
      // Whole, "bc" would run past the clock the server collected.
      expect(await send(again as Uint8Array)).toBe("ok");
      expect(hints).toEqual([]);
      // Only "b": "c" is past the server's clocks, sent by sync step 2.
      const resent = Y.decodeUpdate(again as Uint8Array).structs;
      expect(resent.map((s) => [s.id.clock, s.length])).toEqual([
        [Y.getState(bob.store, BOB) - 2, 1],
      ]);
    } finally {
      done();
    }
  });

  it("moves comment anchors with the items they name", () => {
    const bob = clientOf(BOB, fuzzBase());
    paragraphText(bob).insert(9, "abc");
    const type = paragraphText(bob);
    const anchor = (index: number) =>
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(type, index),
      );
    const comments = bob.getMap<unknown>("comments");
    comments.set("a:thread", { s: anchor(10), e: anchor(11) });
    const before = Y.getState(bob.store, BOB);
    const next = reissueClocks(bob, { client: BOB, clock: 0 }) as number;
    expect(next).not.toBeNull();
    const moved = comments.get("a:thread") as { s: Uint8Array; e: Uint8Array };
    for (const [field, index] of [
      ["s", 10],
      ["e", 11],
    ] as const) {
      const position = Y.decodeRelativePosition(moved[field]);
      expect(position.item?.client).toBe(next);
      expect(
        Y.createAbsolutePositionFromRelativePosition(position, bob)?.index,
      ).toBe(index);
    }
    // Written under the fresh id, never the squatted one.
    expect(Y.getState(bob.store, BOB)).toBe(0);
    expect(before).toBeGreaterThan(0);
  });

  it("an earlier session's id from the device copy is re-issued once its lock is taken", async () => {
    const { server, viewer, send, reconnect, hints, done } = await hub();
    try {
      const earlier = clientOf(BOB, fuzzBase());
      paragraphText(earlier).insert(0, "Hi ");
      const attacker = squatter(BOB, fuzzBase());
      expect(
        await send(
          captured(attacker, () => paragraphText(attacker).insert(9, "Z")),
        ),
      ).toBe("ok");
      const resumed = clientOf(LATE, Y.encodeStateAsUpdate(earlier));
      const acknowledged: AcknowledgedClocks = new Map();
      deviceClocks(resumed, acknowledged, tabLocks(new FakeLocks()));
      expect(await reconnect(resumed, acknowledged)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 0 }]);
      // Not its own yet: re-issued only once its device lock is taken.
      expect(reissueClocks(resumed, hints[0], { acknowledged })).toBeNull();
      expect(await claimClientId(resumed, acknowledged, BOB)).toBe(true);
      expect(reissueClocks(resumed, hints[0], { acknowledged })).not.toBeNull();
      // Not its own id: it keeps writing under the one it has.
      expect(resumed.clientID).toBe(LATE);
      expect(await reconnect(resumed, acknowledged)).toBe("ok");
      for (const doc of [server, viewer, resumed])
        expect(text(doc)).toBe("Hi some text");
    } finally {
      done();
    }
  });

  it("a reload remembers the ids the device wrote under, so a long squat is caught (#422)", async () => {
    const { server, viewer, send, reconnect, hints, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      await discardedLoad(store, device, send, "bc");
      // Someone squats at his next clock with a run longer than those edits.
      const attacker = squatter(BOB, Y.encodeStateAsUpdate(server));
      expect(
        await send(
          captured(attacker, () => paragraphText(attacker).insert(0, "ZXZZ")),
        ),
      ).toBe("ok");
      expect(text(server)).toBe("ZXZZsome texta");
      // The next page load restores the copy under a fresh id.
      const [resumed] = await restoredTabs(store, device, [LATE]);
      expect(text(resumed.doc)).toBe("some textabc");
      // Its re-send from the acknowledged clock meets the squat.
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
        "update_overlap",
      );
      expect(hints).toEqual([{ client: BOB, clock: 1 }]);
      expect(
        reissueClocks(resumed.doc, hints[0], {
          acknowledged: resumed.acknowledged,
        }),
      ).not.toBeNull();
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
      // Bob's offline edits land under a fresh id; the squatter's run at
      // his clocks is deleted, and what it wrote past them stays.
      for (const doc of [server, viewer, resumed.doc])
        expect(text(doc)).toBe("some textabcZZ");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("a reload doesn't take an earlier load's deletes the copy missed for a squat", async () => {
    const { server, viewer, send, reconnect, hints, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      const locks = tabLocks(device);
      const binding = bindLocalCopy(bob, FUZZ_DOCUMENT, store, {
        debounceMs: 60_000,
        clientClocks: deviceClocks(bob, acknowledged, locks),
      });
      await binding.hydrated;
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "abc"))),
      ).toBe("ok");
      acknowledge(bob, acknowledged);
      await binding.flush();
      // Then, before the copy's next save, he deletes some of it (a tab
      // closed) and types on, and the server takes and acknowledges both.
      expect(
        await send(captured(bob, () => paragraphText(bob).delete(10, 1))),
      ).toBe("ok");
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(11, "d"))),
      ).toBe("ok");
      acknowledge(bob, acknowledged);
      binding.destroy();
      locks.release();
      expect(text(server)).toBe("some textacd");
      const [resumed] = await restoredTabs(store, device, [LATE]);
      expect(text(resumed.doc)).toBe("some textabc");
      expect(resumed.acknowledged.get(BOB)).toBe(3);
      // Hocuspocus broadcasts a document's stored state as it loads it, so
      // the reload can get it before its sync: Bob's items again, the
      // deleted one as deleted content, over the copy's live one.
      const loaded = loadBroadcast(server);
      const hint = squattedClock(resumed.doc, loaded, resumed.acknowledged);
      if (hint)
        reissueClocks(resumed.doc, hint, {
          acknowledged: resumed.acknowledged,
        });
      expect(hint).toBeNull();
      Y.applyUpdate(resumed.doc, loaded);
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
      expect(hints).toEqual([]);
      for (const doc of [server, viewer, resumed.doc])
        expect(text(doc)).toBe("some textacd");
      // Someone else's items at those clocks are still caught.
      const forged = squatter(BOB, fuzzBase());
      paragraphText(forged).insert(0, "Z");
      expect(
        squattedClock(
          resumed.doc,
          Y.encodeStateAsUpdate(forged),
          resumed.acknowledged,
        ),
      ).toEqual({ client: BOB, clock: 0 });
    } finally {
      done();
    }
  });

  it("a collected plant at a stored id's next clocks is caught in the load-time broadcast", async () => {
    const { server, viewer, send, reconnect, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      await discardedLoad(store, device, send, "bcdef");
      // Collected structs carry no content, so this squat deletes nothing
      // but still holds Bob's next clocks.
      expect(
        await send(
          encodeUpdate([
            { client: BOB, clock: 1, structs: [{ kind: "gc", len: 5 }] },
          ]),
        ),
      ).toBe("ok");
      const [resumed] = await restoredTabs(store, device, [LATE]);
      const loaded = loadBroadcast(server);
      // Over his live offline items, under no deleted block: a squat.
      const hint = squattedClock(resumed.doc, loaded, resumed.acknowledged);
      expect(hint).toEqual({ client: BOB, clock: 1 });
      expect(
        reissueClocks(resumed.doc, hint as OverlapHint, {
          acknowledged: resumed.acknowledged,
        }),
      ).not.toBeNull();
      Y.applyUpdate(resumed.doc, loaded);
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
      for (const doc of [server, viewer, resumed.doc])
        expect(text(doc)).toBe("some textabcdef");
    } finally {
      done();
    }
  });

  it("a collected plant whose frame deletes a block further up, not its text's own parent, is still caught", async () => {
    const { send, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      await discardedLoad(store, device, send, "bcdef");
      const [resumed] = await restoredTabs(store, device, [LATE]);
      // An honest frame that deletes the paragraph collects its text node
      // too; this one names the paragraph and leaves the text node live.
      const paragraph = (paragraphText(resumed.doc).parent as Y.XmlElement)
        ._item as Y.Item;
      const frame = encodeUpdate(
        [{ client: BOB, clock: 1, structs: [{ kind: "gc", len: 5 }] }],
        [{ client: paragraph.id.client, ranges: [[paragraph.id.clock, 1]] }],
      );
      expect(squattedClock(resumed.doc, frame, resumed.acknowledged)).toEqual({
        client: BOB,
        clock: 1,
      });
    } finally {
      done();
    }
  });

  it("a collected plant racing a reload's sync is caught when its broadcast arrives", async () => {
    const { server, viewer, send, reconnect, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      await discardedLoad(store, device, send, "bcdef");
      const [resumed] = await restoredTabs(store, device, [LATE]);
      const step2 = Y.encodeStateAsUpdate(
        resumed.doc,
        Y.encodeStateVector(server),
      );
      // The plant lands between the server's sync step 1 and Bob's step 2,
      // which then overlaps it; its broadcast reaches him after.
      const broadcasts: Uint8Array[] = [];
      server.on("update", (update: Uint8Array) => broadcasts.push(update));
      expect(
        await send(
          encodeUpdate([
            { client: BOB, clock: 1, structs: [{ kind: "gc", len: 3 }] },
          ]),
        ),
      ).toBe("ok");
      expect(await send(step2)).toBe("update_overlap");
      const [plant] = broadcasts;
      const hint = squattedClock(resumed.doc, plant, resumed.acknowledged);
      expect(hint).toEqual({ client: BOB, clock: 1 });
      reissueClocks(resumed.doc, hint as OverlapHint, {
        acknowledged: resumed.acknowledged,
      });
      Y.applyUpdate(resumed.doc, plant);
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
      for (const doc of [server, viewer, resumed.doc])
        expect(text(doc)).toBe("some textabcdef");
    } finally {
      done();
    }
  });

  for (const [shape, block] of BLOCKS)
    for (const typedAfter of [false, true])
      it(`a reload doesn't take ${shape} deleted after the copy's save, collected on the server, for a squat${
        typedAfter ? " (nor bring back text deleted after it)" : ""
      }`, async () => {
        const { server, viewer, send, reconnect, hints, done } = await hub();
        const device = new FakeLocks();
        const store = new LocalDocStore(createMemoryBackend(), "ws.example");
        try {
          const bob = clientOf(BOB, fuzzBase());
          const acknowledged: AcknowledgedClocks = new Map();
          const locks = tabLocks(device);
          const binding = bindLocalCopy(bob, FUZZ_DOCUMENT, store, {
            debounceMs: 60_000,
            clientClocks: deviceClocks(bob, acknowledged, locks),
          });
          await binding.hydrated;
          const fragment = bob.getXmlFragment("default");
          expect(
            await send(
              captured(bob, () => {
                const text = new Y.XmlText();
                fragment.insert(fragment.length, [block(text)]);
                text.insert(0, "hello");
              }),
            ),
          ).toBe("ok");
          if (typedAfter)
            expect(
              await send(
                captured(bob, () => paragraphText(bob).insert(9, "xyz")),
              ),
            ).toBe("ok");
          acknowledge(bob, acknowledged);
          await binding.flush();
          // He deletes the block (and the text typed after it) before the
          // copy's next save; the server collects the block's content.
          expect(
            await send(
              captured(bob, () => fragment.delete(fragment.length - 1, 1)),
            ),
          ).toBe("ok");
          if (typedAfter)
            expect(
              await send(captured(bob, () => paragraphText(bob).delete(9, 3))),
            ).toBe("ok");
          acknowledge(bob, acknowledged);
          binding.destroy();
          locks.release();
          const [resumed] = await restoredTabs(store, device, [LATE]);
          const loaded = loadBroadcast(server);
          expect(
            Y.decodeUpdate(loaded).structs.some(
              (struct) => struct instanceof Y.GC && struct.id.client === BOB,
            ),
          ).toBe(true);
          // Neither the load-time broadcast nor sync step 2 is a squat.
          for (const frame of [
            loaded,
            encodeStateWithoutPending(server, Y.encodeStateVector(resumed.doc)),
          ])
            expect(
              squattedClock(resumed.doc, frame, resumed.acknowledged),
            ).toBeNull();
          Y.applyUpdate(resumed.doc, loaded);
          expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
          expect(hints).toEqual([]);
          const blocks = (doc: Y.Doc) =>
            doc.getXmlFragment("default").toString();
          expect(blocks(resumed.doc)).toBe(blocks(server));
          expect(blocks(viewer)).toBe(blocks(server));
          expect(blocks(server)).not.toContain("hello");
          expect(text(server)).toBe("some text");
        } finally {
          done();
        }
      });

  for (const { squat, offline, expected } of [
    { squat: "ZXZZ", offline: "bc", expected: "some textabcZZ" },
    { squat: "Z", offline: "bcdef", expected: "some textabcdef" },
  ])
    for (const order of ["owner first", "other tab first"])
      it(`two tabs restoring one copy re-issue a stored id once (${squat}, ${order})`, async () => {
        const { server, viewer, send, reconnect, hints, done } = await hub();
        const device = new FakeLocks();
        const store = new LocalDocStore(createMemoryBackend(), "ws.example");
        try {
          await discardedLoad(store, device, send, offline);
          const attacker = squatter(BOB, Y.encodeStateAsUpdate(server));
          expect(
            await send(
              captured(attacker, () =>
                paragraphText(attacker).insert(0, squat),
              ),
            ),
          ).toBe("ok");
          // Browser session restore: two tabs load the copy together, and
          // Bob's tab is gone, so no session shows his id.
          const tabs = await restoredTabs(store, device, [3101, 3102]);
          const [owner, other] = tabs;
          expect(owner.acknowledged.has(BOB)).toBe(true);
          expect(other.acknowledged.has(BOB)).toBe(false);
          for (const tab of order === "owner first" ? tabs : [other, owner]) {
            const result = await reconnect(tab.doc, tab.acknowledged);
            if (result === "ok") continue;
            expect(result).toBe("update_overlap");
            const hint = hints.at(-1) as OverlapHint;
            const claimed = await claimClientId(
              tab.doc,
              tab.acknowledged,
              hint.client,
            );
            const moved = reissueClocks(tab.doc, hint, {
              acknowledged: tab.acknowledged,
            });
            expect(moved !== null).toBe(tab === owner && claimed);
            expect(await reconnect(tab.doc, tab.acknowledged)).toBe("ok");
          }
          for (const tab of tabs)
            Y.applyUpdate(tab.doc, Y.encodeStateAsUpdate(server));
          for (const doc of [server, viewer, ...tabs.map((tab) => tab.doc)])
            expect(text(doc)).toBe(expected);
          expect(compareFreshClient(server)).toBe("same");
        } finally {
          done();
        }
      });

  for (const [manager, device] of [
    ["without Web Locks", null],
    ["with a lock manager that rejects every request", rejectingLocks],
  ] as const)
    for (const legacy of [false, true])
      it(`${manager}, a short squat on an earlier load's id is caught as before #422${
        legacy ? " (copy saved before #422)" : ""
      }`, async () => {
        const { server, viewer, send, reconnect, hints, done } = await hub();
        const store = new LocalDocStore(createMemoryBackend(), "ws.example");
        try {
          await discardedLoad(store, device, send, "bcdef", legacy);
          const attacker = squatter(BOB, Y.encodeStateAsUpdate(server));
          expect(
            await send(
              captured(attacker, () => paragraphText(attacker).insert(0, "Z")),
            ),
          ).toBe("ok");
          const [resumed] = await restoredTabs(store, device, [LATE]);
          // Nothing taken in from the copy, nothing left to another tab...
          expect([...resumed.acknowledged]).toEqual([]);
          // ...so everything the server holds of Bob is sent again.
          expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
            "update_overlap",
          );
          const hint = hints.at(-1) as OverlapHint;
          expect(hint.client).toBe(BOB);
          // No session shows his id: the awareness rule adopts it.
          const awareness = new Awareness(resumed.doc);
          expect(
            await claimClientId(
              resumed.doc,
              resumed.acknowledged,
              hint.client,
              awareness,
            ),
          ).toBe(true);
          expect(
            reissueClocks(resumed.doc, hint, {
              awareness,
              acknowledged: resumed.acknowledged,
            }),
          ).not.toBeNull();
          awareness.destroy();
          expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
          for (const doc of [server, viewer, resumed.doc])
            expect(text(doc)).toBe("some textabcdef");
          expect(compareFreshClient(server)).toBe("same");
        } finally {
          done();
        }
      });

  it("a save names its own id even when its lock request never settles", async () => {
    const doc = clientOf(LATE, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    const clocks = deviceClocks(doc, acknowledged, tabLocks(hungLocks));
    paragraphText(doc).insert(0, "Hi ");
    // Settles after the 500 ms wait, not at the test's timeout.
    expect(await clocks.saved()).toEqual({ own: [[LATE, 0]], restored: [] });
  });

  it("without Web Locks, an id a live session shows is left alone", async () => {
    const tab = clientOf(LATE, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    deviceClocks(tab, acknowledged, tabLocks(null));
    const awareness = new Awareness(tab);
    awareness.getStates().set(BOB, { user: { name: "Bob" } });
    expect(await claimClientId(tab, acknowledged, BOB, awareness)).toBe(false);
    expect(
      reissueClocks(
        tab,
        { client: BOB, clock: 0 },
        { awareness, acknowledged },
      ),
    ).toBeNull();
    awareness.destroy();
  });

  it("presence under a stored id doesn't keep its owner from re-issuing it", async () => {
    const tab = clientOf(LATE, fuzzBase());
    const earlier = clientOf(BOB, fuzzBase());
    paragraphText(earlier).insert(0, "Hi ");
    Y.applyUpdate(tab, Y.encodeStateAsUpdate(earlier));
    const acknowledged: AcknowledgedClocks = new Map();
    const clocks = deviceClocks(tab, acknowledged, tabLocks(new FakeLocks()));
    await clocks.restore([[BOB, 0]]);
    // A squatter publishes presence under the closed tab's id.
    const awareness = new Awareness(tab);
    awareness.getStates().set(BOB, { user: { name: "Bob" } });
    expect(
      reissueClocks(
        tab,
        { client: BOB, clock: 0 },
        { awareness, acknowledged },
      ),
    ).not.toBeNull();
    expect(text(tab)).toBe("Hi some text");
    awareness.destroy();
  });

  it("stored ids are saved with the ids it wrote first, and acknowledged on sync", async () => {
    const doc = clientOf(LATE, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    const device = new FakeLocks();
    const clocks = deviceClocks(doc, acknowledged, tabLocks(device));
    let saves = 0;
    clocks.watch(() => saves++);
    // Not written under yet: nothing of its own to remember.
    expect(await clocks.saved()).toEqual({ own: [], restored: [] });
    await clocks.restore([
      [BOB, 1],
      [LATE, 9],
      [NOBODY, GIVEN_UP],
    ]);
    // Its own id is never taken in from an earlier page load.
    expect([...acknowledged]).toEqual([
      [BOB, 1],
      [NOBODY, GIVEN_UP],
    ]);
    paragraphText(doc).insert(0, "Hi ");
    expect(await clocks.saved()).toEqual({
      own: [[LATE, 0]],
      restored: [
        [BOB, 1],
        [NOBODY, GIVEN_UP],
      ],
    });
    // Each id it writes under is locked to it before a save names it.
    expect(device.isHeld(`tinydocy-client/${FUZZ_DOCUMENT}/${LATE}`)).toBe(
      true,
    );
    // The copy holds three of Bob's clocks; the sync carried them all.
    const bob = clientOf(BOB, fuzzBase());
    paragraphText(bob).insert(0, "abc");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(bob));
    acknowledge(doc, acknowledged);
    expect(await clocks.saved()).toEqual({
      own: [[LATE, 3]],
      restored: [
        [BOB, 3],
        [NOBODY, GIVEN_UP],
      ],
    });
    // The move asks for a save; an acknowledgement moving nothing doesn't.
    expect(saves).toBe(1);
    acknowledge(doc, acknowledged);
    expect(saves).toBe(1);
  });

  it("an acknowledgement saves its clock, so a reload re-sends nothing", async () => {
    const { server, send, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acked: AcknowledgedClocks = new Map();
      const locks = tabLocks(device);
      const saving = bindLocalCopy(bob, FUZZ_DOCUMENT, store, {
        clientClocks: deviceClocks(bob, acked, locks),
        debounceMs: 1,
      });
      await saving.hydrated;
      const big = "x".repeat(20_000);
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, big))),
      ).toBe("ok");
      // Saved before the acknowledgement arrives; then nothing changes.
      await saving.flush(true);
      acknowledge(bob, acked);
      await new Promise((resolve) => setTimeout(resolve, 20));
      saving.destroy();
      locks.release();
      const [resumed] = await restoredTabs(store, device, [LATE]);
      expect(resumed.acknowledged.get(BOB)).toBe(20_000);
      expect(
        unverifiedUpdate(
          resumed.doc,
          Y.decodeStateVector(Y.encodeStateVector(server)),
          resumed.acknowledged,
        ),
      ).toBeNull();
    } finally {
      done();
    }
  });

  it("frames that landed before a disconnect pass the re-send", async () => {
    const { server, viewer, send, reconnect, hints, logged, done } =
      await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(0, "Hi "))),
      ).toBe("ok");
      acknowledge(bob, acknowledged);
      // Applied, but the socket dropped before the acknowledgement.
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(3, "all "))),
      ).toBe("ok");
      paragraphText(bob).insert(7, "of ");
      expect(
        unverifiedUpdate(
          bob,
          Y.decodeStateVector(Y.encodeStateVector(server)),
          acknowledged,
        ),
      ).not.toBeNull();
      expect(await reconnect(bob, acknowledged)).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("Hi all of some text");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toEqual([]);
      // Everything acknowledged: nothing to send again.
      acknowledge(bob, acknowledged);
      expect(
        unverifiedUpdate(
          bob,
          Y.decodeStateVector(Y.encodeStateVector(server)),
          acknowledged,
        ),
      ).toBeNull();
    } finally {
      done();
    }
  });

  it("is not re-issued for an id another tab on this device holds", async () => {
    const device = new FakeLocks();
    const tab = clientOf(LATE, fuzzBase());
    const other = clientOf(BOB, fuzzBase());
    paragraphText(other).insert(0, "Hi ");
    Y.applyUpdate(tab, Y.encodeStateAsUpdate(other));
    // The other tab, still open, holds the lock on the id it writes under.
    const otherLocks = tabLocks(device);
    expect(await otherLocks.claim(BOB)).toBe(true);
    const acknowledged: AcknowledgedClocks = new Map();
    deviceClocks(tab, acknowledged, tabLocks(device));
    expect(await claimClientId(tab, acknowledged, BOB)).toBe(false);
    expect(
      reissueClocks(tab, { client: BOB, clock: 0 }, { acknowledged }),
    ).toBeNull();
    // Nor re-sent from here: the other tab does that.
    expect(unverifiedUpdate(tab, new Map([[BOB, 1]]), acknowledged)).toBeNull();
    expect(text(tab)).toBe("Hi some text");
    // Once that tab closes, its id is this one's to take.
    otherLocks.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await claimClientId(tab, acknowledged, BOB)).toBe(true);
  });

  it("is not hinted for an honest re-send over collected clocks", async () => {
    const { server, send, hints, logged, done } = await hub();
    try {
      // Bob's paragraph lands, then someone deletes it: the server
      // collects his text (its parent is gone).
      const bob = clientOf(BOB, fuzzBase());
      const typed = captured(bob, () =>
        bob.getXmlFragment("default").push([ownParagraph("xy")]),
      );
      expect(await send(typed)).toBe("ok");
      expect(await send(deleteOwnParagraph(server))).toBe("ok");
      // His re-send of "xy", run on with "z", reaches past the collected
      // clocks: refused, but nobody squatted them, so no hint.
      paragraphXmlText(bob).insert(2, "z");
      const resend = Y.encodeStateAsUpdate(
        bob,
        Y.encodeStateVector(clientOf(NOBODY, fuzzBase())),
      );
      expect(await send(resend)).toBe("update_overlap");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toMatchObject([
        { kind: "collected" },
      ]);
    } finally {
      done();
    }
  });
});

/** A collected struct over `client`'s clocks from `clock`, as an attacker writes one. */
const gcPlant = (client: number, clock: number, length: number) =>
  encodeUpdate([{ client, clock, structs: [{ kind: "gc", len: length }] }]);

/** A paragraph holding `text`. */
function ownParagraph(text: string): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  return paragraph;
}

/** The text of the paragraph after "some text" (`ownParagraph`'s). */
const paragraphXmlText = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").get(2) as Y.XmlElement).get(0) as Y.XmlText;

/** Someone else deleting the paragraph after "some text", as an update. */
function deleteOwnParagraph(server: Y.Doc): Uint8Array {
  const other = clientOf(LATE, Y.encodeStateAsUpdate(server));
  return captured(other, () => other.getXmlFragment("default").delete(2, 1));
}

/**
 * Items under `client`'s id at its next clock, `length` characters of
 * text, inside a paragraph of the attacker's own that the same update
 * deletes: the server collects them as it applies it.
 */
function collectedByServer(
  server: Y.Doc,
  client: number,
  length: number,
): Uint8Array {
  const attacker = clientOf(ATTACKER, Y.encodeStateAsUpdate(server));
  return captured(attacker, () => {
    const fragment = attacker.getXmlFragment("default");
    const paragraph = new Y.XmlElement("paragraph");
    fragment.push([paragraph]);
    attacker.clientID = client;
    paragraph.insert(0, [new Y.XmlText("z".repeat(length))]);
    attacker.clientID = ATTACKER;
    fragment.delete(fragment.length - 1, 1);
  });
}

/** The attacker's copy of the server's document. */
const attackerOf = (server: Y.Doc) =>
  clientOf(ATTACKER, Y.encodeStateAsUpdate(server));

/**
 * Other ways to make the server hold `client`'s next clocks (from 0)
 * collected, each without a GC struct under that client.
 */
const collectedPlants: [
  name: string,
  plant: (server: Y.Doc) => Uint8Array[],
][] = [
  [
    "written in the attacker's paragraph, deleted by a later update",
    (server) => {
      const attacker = attackerOf(server);
      const fragment = attacker.getXmlFragment("default");
      const written = captured(attacker, () => {
        const paragraph = new Y.XmlElement("paragraph");
        fragment.push([paragraph]);
        attacker.clientID = BOB;
        paragraph.insert(0, [new Y.XmlText("zzz")]);
        attacker.clientID = ATTACKER;
      });
      return [
        written,
        captured(attacker, () => fragment.delete(fragment.length - 1, 1)),
      ];
    },
  ],
  [
    "anchored on the attacker's own collected struct",
    () => [
      encodeUpdate([
        { client: ATTACKER, clock: 0, structs: [{ kind: "gc", len: 1 }] },
        {
          client: BOB,
          clock: 0,
          structs: [
            {
              kind: "item",
              origin: { client: ATTACKER, clock: 0 },
              content: { k: "string", s: "zzz" },
            },
          ],
        },
      ]),
    ],
  ],
  [
    "written into a paragraph deleted earlier",
    (server) => {
      const attacker = attackerOf(server);
      const fragment = attacker.getXmlFragment("default");
      const pushed = captured(attacker, () =>
        fragment.push([new Y.XmlElement("paragraph")]),
      );
      const deleted = captured(attacker, () =>
        fragment.delete(fragment.length - 1, 1),
      );
      const { id } = Y.decodeUpdate(pushed).structs[0];
      return [
        pushed,
        deleted,
        encodeUpdate([
          {
            client: BOB,
            clock: 0,
            structs: [
              {
                kind: "item",
                parent: { client: id.client, clock: id.clock },
                content: { k: "string", s: "zzz" },
              },
            ],
          },
        ]),
      ];
    },
  ],
  [
    "attributes on the attacker's paragraph, deleted by a later update",
    (server) => {
      const attacker = attackerOf(server);
      const fragment = attacker.getXmlFragment("default");
      const written = captured(attacker, () => {
        const paragraph = new Y.XmlElement("paragraph");
        fragment.push([paragraph]);
        attacker.clientID = BOB;
        paragraph.setAttribute("a", "1");
        paragraph.setAttribute("b", "2");
        attacker.clientID = ATTACKER;
      });
      return [
        written,
        captured(attacker, () => fragment.delete(fragment.length - 1, 1)),
      ];
    },
  ],
];

describe("a collected struct planted at someone's next clock (#421)", () => {
  // A plant shorter than Bob's offline run: his sync step 2 starts past it,
  // anchored on it. One longer: only the re-send of his own clocks meets it.
  for (const length of [1, 20])
    it(`offline: refused with a hint, re-issued, nothing lost (plant of ${length})`, async () => {
      const { server, viewer, send, reconnect, hints, logged, done } =
        await hub();
      try {
        const bob = clientOf(BOB, fuzzBase());
        // His session synced before he went offline.
        const acknowledged: AcknowledgedClocks = new Map();
        acknowledge(bob, acknowledged);
        paragraphText(bob).insert(0, "Hi ");
        // Only his id and next clock, from his last awareness state.
        expect(await send(gcPlant(BOB, 0, length))).toBe("ok");
        // The provider applies the server's sync step 2 first: its delete
        // set leaves his own text alone.
        Y.applyUpdate(
          bob,
          encodeStateWithoutPending(server, Y.encodeStateVector(bob)),
        );
        expect(text(bob)).toBe("Hi some text");

        expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
        expect(hints).toEqual([{ client: BOB, clock: 0, kind: "gc" }]);
        expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
        // The server's delete set never reached his own text.
        expect(text(bob)).toBe("Hi some text");

        reissueClocks(bob, hints[0], { acknowledged });
        expect(await reconnect(bob, acknowledged)).toBe("ok");
        for (const doc of [server, viewer, bob])
          expect(text(doc)).toBe("Hi some text");
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        done();
      }
    });

  // A plant shorter than his offline edits, as long, and far longer.
  for (const length of [1, 3, 1000])
    it(`a page reload with offline edits: the stored ids catch a plant of ${length}`, async () => {
      const { server, viewer, send, reconnect, hints, logged, done } =
        await hub();
      const device = new FakeLocks();
      const store = new LocalDocStore(createMemoryBackend(), "ws.example");
      try {
        // Bob types "a" online, then "Hi " offline, and closes the tab.
        await discardedLoad(store, device, send, "Hi ");
        expect(await send(gcPlant(BOB, 1, length))).toBe("ok");
        // The next page load restores the copy under a fresh id.
        const [resumed] = await restoredTabs(store, device, [LATE]);
        expect(resumed.acknowledged.has(BOB)).toBe(true);
        expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
          "update_overlap",
        );
        expect(hints).toEqual([{ client: BOB, clock: 1, kind: "gc" }]);
        expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
        // The server's sync step 2 never reached his own text.
        expect(text(resumed.doc)).toBe("some textaHi ");
        expect(
          reissueClocks(resumed.doc, hints[0], {
            acknowledged: resumed.acknowledged,
          }),
        ).not.toBeNull();
        expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe("ok");
        // He types on: it lands next to his text.
        const typed = captured(resumed.doc, () =>
          paragraphText(resumed.doc).insert(13, "there"),
        );
        expect(await send(typed)).toBe("ok");
        for (const doc of [server, viewer, resumed.doc])
          expect(text(doc)).toBe("some textaHi there");
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        done();
      }
    });

  it("live: a frame over the plant, sent before its broadcast, is refused with a hint", async () => {
    const { server, viewer, send, sync, hints, logged, done } = await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "a"))),
      ).toBe("ok");
      expect(await send(gcPlant(BOB, 1, 1))).toBe("ok");
      const typed = captured(bob, () => paragraphText(bob).insert(10, "bc"));
      expect(await send(typed)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 1, kind: "gc" }]);
      expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);

      reissueClocks(bob, hints[0]);
      expect(await sync(bob)).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("some textabc");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  // Written as items under his id inside the attacker's own paragraph,
  // deleted with it in the same update: the server collects them itself.
  for (const length of [1, 20])
    it(`offline, collected by the server itself: refused with a hint (plant of ${length})`, async () => {
      const { server, viewer, send, reconnect, hints, logged, done } =
        await hub();
      try {
        const bob = clientOf(BOB, fuzzBase());
        const acknowledged: AcknowledgedClocks = new Map();
        acknowledge(bob, acknowledged);
        paragraphText(bob).insert(0, "Hi ");
        expect(await send(collectedByServer(server, BOB, length))).toBe("ok");
        expect(
          server.store.clients
            .get(BOB)
            ?.every((struct) => !(struct instanceof Y.Item)),
        ).toBe(true);
        Y.applyUpdate(
          bob,
          encodeStateWithoutPending(server, Y.encodeStateVector(bob)),
        );
        expect(text(bob)).toBe("Hi some text");

        expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
        expect(hints).toEqual([{ client: BOB, clock: 0, kind: "gc" }]);
        expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
        reissueClocks(bob, hints[0], { acknowledged });
        expect(await reconnect(bob, acknowledged)).toBe("ok");
        for (const doc of [server, viewer, bob])
          expect(text(doc)).toBe("Hi some text");
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        done();
      }
    });

  for (const [name, plant] of collectedPlants)
    it(`offline, ${name}: refused with a hint, nothing lost`, async () => {
      const { server, viewer, send, reconnect, hints, logged, done } =
        await hub();
      try {
        const bob = clientOf(BOB, fuzzBase());
        const acknowledged: AcknowledgedClocks = new Map();
        acknowledge(bob, acknowledged);
        paragraphText(bob).insert(0, "Hi ");
        for (const update of plant(server))
          expect(await send(update)).toBe("ok");
        expect(server.store.clients.get(BOB)?.[0]).toBeInstanceOf(Y.GC);
        Y.applyUpdate(
          bob,
          encodeStateWithoutPending(server, Y.encodeStateVector(bob)),
        );
        expect(text(bob)).toBe("Hi some text");

        expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
        expect(hints).toEqual([{ client: BOB, clock: 0, kind: "gc" }]);
        expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
        reissueClocks(bob, hints[0], { acknowledged });
        expect(await reconnect(bob, acknowledged)).toBe("ok");
        for (const doc of [server, viewer, bob])
          expect(text(doc)).toBe("Hi some text");
        expect(compareFreshClient(server)).toBe("same");
      } finally {
        done();
      }
    });

  it("a tab typing on in a paragraph another tab deleted with its unsynced text: re-issued, stays deleted", async () => {
    const { server, viewer, send, sync, hints, logged, done } = await hub();
    try {
      // Two tabs of one device share the offline copy: the second deletes
      // the first one's unsynced paragraph, which goes out collected.
      const first = clientOf(BOB, fuzzBase());
      first.getXmlFragment("default").push([ownParagraph("xy")]);
      const second = clientOf(LATE, Y.encodeStateAsUpdate(first));
      second.getXmlFragment("default").delete(2, 1);
      expect(
        await send(Y.encodeStateAsUpdate(second, Y.encodeStateVector(server))),
      ).toBe("ok");
      // The first, not yet seeing it, types at the end of the line: the
      // server can't tell it from typing on past a plant.
      const typed = captured(first, () =>
        paragraphXmlText(first).insert(2, "z"),
      );
      expect(await send(typed)).toBe("update_overlap");
      expect(hints).toHaveLength(1);
      expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
      // The re-issue converges, and the paragraph stays deleted.
      reissueClocks(first, hints[0]);
      expect(await sync(first)).toBe("ok");
      const expected = server.getXmlFragment("default").toString();
      expect(expected).not.toContain("xy");
      for (const doc of [viewer, first])
        expect(doc.getXmlFragment("default").toString()).toBe(expected);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("honest collected runs pass: offline writes deleted before the reconnect", async () => {
    const { server, viewer, send, reconnect, hints, logged, done } =
      await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      // Offline: a paragraph typed into and deleted, then more text. Yjs
      // sends the paragraph's text as collected, at clocks the server
      // has never seen.
      bob.getXmlFragment("default").push([ownParagraph("gone")]);
      paragraphXmlText(bob).insert(4, " too");
      bob.getXmlFragment("default").delete(2, 1);
      paragraphText(bob).insert(9, "!");
      const offline = Y.decodeUpdate(
        Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server)),
      ).structs;
      expect(offline.some((struct) => struct instanceof Y.GC)).toBe(true);
      expect(await reconnect(bob, acknowledged)).toBe("ok");
      acknowledge(bob, acknowledged);

      // Live, in one transaction: written and deleted, also collected.
      const live = captured(bob, () =>
        bob.transact(() => {
          bob.getXmlFragment("default").push([ownParagraph("blink")]);
          bob.getXmlFragment("default").delete(2, 1);
        }),
      );
      expect(Y.decodeUpdate(live).structs.some((s) => s instanceof Y.GC)).toBe(
        true,
      );
      expect(await send(live)).toBe("ok");
      // A repeat of them all, and his next keystroke right after.
      expect(await send(Y.encodeStateAsUpdate(bob))).toBe("ok");
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(10, "?"))),
      ).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("some text!?");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toEqual([]);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("typing on in a paragraph someone else deleted, on the same connection: no hint", async () => {
    const { server, viewer, send, connect, sync, hints, logged, done } =
      await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const own = connect();
      for (const typed of ["x", "y"])
        expect(
          await send(
            captured(bob, () =>
              typed === "x"
                ? bob.getXmlFragment("default").push([ownParagraph("x")])
                : paragraphXmlText(bob).insert(1, "y"),
            ),
            own,
          ),
        ).toBe("ok");
      expect(await send(deleteOwnParagraph(server))).toBe("ok");
      // Bob types on before the delete reaches him: his "z" hangs off his
      // collected "y", which his own connection wrote.
      const typed = captured(bob, () => paragraphXmlText(bob).insert(2, "z"));
      expect(await send(typed, own)).toBe("ok");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toEqual([]);
      expect(await sync(bob)).toBe("ok");
      const expected = server.getXmlFragment("default").toString();
      expect(expected).not.toContain("xy");
      for (const doc of [viewer, bob])
        expect(doc.getXmlFragment("default").toString()).toBe(expected);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("typing on in a paragraph someone else deleted, after a reconnect: re-issues only that paragraph's text", async () => {
    const { server, viewer, send, sync, hints, logged, done } = await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const vector = Y.encodeStateVector(server);
      // 70 paragraphs typed into and deleted offline: collected clocks
      // all along his id, which must not widen what the hint covers.
      for (let run = 0; run < 70; run++) {
        bob.transact(() => {
          const fragment = bob.getXmlFragment("default");
          fragment.push([ownParagraph("ab")]);
          fragment.delete(fragment.length - 1, 1);
        });
        paragraphText(bob).insert(0, "k");
      }
      bob.getXmlFragment("default").push([ownParagraph("hello")]);
      expect(await send(Y.encodeStateAsUpdate(bob, vector))).toBe("ok");
      const hello = (
        Y.getItem(
          server.store,
          Y.createID(BOB, Y.getState(server.store, BOB) - 1),
        ) as Y.Item
      ).id.clock;
      expect(await send(deleteOwnParagraph(server))).toBe("ok");
      // Bob reconnects (another connection) and types on before the delete
      // reaches him: his "!" hangs off his collected "o", the last of his
      // clocks, which the server can't tell from typing past a plant.
      const typed = captured(bob, () => paragraphXmlText(bob).insert(5, "!"));
      expect(await send(typed)).toBe("update_overlap");
      expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
      // From the text node holding "hello", the first of the clocks the
      // delete collected there, not from his first clock.
      expect(hints).toEqual([{ client: BOB, clock: hello - 1, kind: "gc" }]);
      const before = Y.encodeStateAsUpdate(server).byteLength;
      const next = reissueClocks(bob, hints[0]) as number;
      // The text node, "hello" and "!".
      expect(Y.getState(bob.store, next)).toBe(7);
      expect(await sync(bob)).toBe("ok");
      const expected = server.getXmlFragment("default").toString();
      expect(expected).not.toContain("hello");
      expect(text(server)).toBe(`${"k".repeat(70)}some text`);
      for (const doc of [viewer, bob])
        expect(doc.getXmlFragment("default").toString()).toBe(expected);
      expect(Y.encodeStateAsUpdate(server).byteLength).toBeLessThan(
        before + 64,
      );
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("typing on next to text of theirs collected earlier: no hint", async () => {
    const { server, send, hints, logged, done } = await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      expect(
        await send(
          captured(bob, () =>
            bob.getXmlFragment("default").push([ownParagraph("xy")]),
          ),
        ),
      ).toBe("ok");
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "!"))),
      ).toBe("ok");
      expect(await send(deleteOwnParagraph(server))).toBe("ok");
      // Offline, he typed on in the deleted paragraph: his last clocks on
      // the server are live, so it isn't typing past a plant.
      const typed = captured(bob, () => paragraphXmlText(bob).insert(2, "z"));
      expect(await send(typed)).toBe("ok");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toEqual([]);
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("a pending plant its owner's write cuts leaves nothing behind", async () => {
    const { server, viewer, send, sync, hints, logged, done } = await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      // Collected clocks ahead of his next one: they wait pending.
      expect(await send(gcPlant(BOB, 5, 300))).toBe("ok");
      expect(server.store.pendingStructs).not.toBeNull();
      expect(
        await send(
          captured(bob, () =>
            bob.getXmlFragment("default").push([ownParagraph("")]),
          ),
        ),
      ).toBe("ok");
      const vector = Y.encodeStateVector(server);
      for (let typed = 0; typed < 100; typed++)
        paragraphXmlText(bob).insert(typed, "a");
      // His write cuts the plant: his own items land at its clocks.
      expect(await send(Y.encodeStateAsUpdate(bob, vector))).toBe("ok");
      expect(server.store.pendingStructs).toBeNull();
      expect(
        server.store.clients
          .get(BOB)
          ?.every((struct) => struct instanceof Y.Item),
      ).toBe(true);
      expect(
        await send(captured(bob, () => paragraphXmlText(bob).insert(100, "b"))),
      ).toBe("ok");
      expect(hints).toEqual([]);
      expect(logged("ws_update_overlap")).toEqual([]);
      for (const doc of [server, viewer, bob])
        expect(paragraphXmlText(doc).toString()).toBe(`${"a".repeat(100)}b`);
      expect(await sync(bob)).toBe("ok");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });

  it("a forged map entry at their next clocks that the guard collects is no exemption", async () => {
    const { server, viewer, send, reconnect, hints, logged, done } =
      await hub();
    try {
      const bob = clientOf(BOB, fuzzBase());
      const acknowledged: AcknowledgedClocks = new Map();
      acknowledge(bob, acknowledged);
      paragraphText(bob).insert(0, "Hi ");
      // A map entry Yjs never writes (it has a right origin), under his id
      // at his next clocks, held pending on the attacker's next clock.
      const attacker = 4444;
      expect(
        await send(
          encodeUpdate([
            {
              client: BOB,
              clock: 0,
              structs: [
                {
                  kind: "item",
                  rightOrigin: { client: attacker, clock: 1 },
                  content: { k: "string", s: "z".repeat(20) },
                },
              ],
            },
          ]),
        ),
      ).toBe("ok");
      expect(server.store.pendingStructs).not.toBeNull();
      // Two ordinary `level` values release it: the guard collects it.
      const level = { client: 11, clock: 7 };
      expect(
        await send(
          encodeUpdate([
            {
              client: attacker,
              clock: 0,
              structs: [
                {
                  kind: "item",
                  origin: level,
                  content: { k: "any", vals: [5] },
                },
                {
                  kind: "item",
                  origin: { client: attacker, clock: 0 },
                  content: { k: "any", vals: [6] },
                },
              ],
            },
          ]),
        ),
      ).toBe("ok");
      expect(server.store.clients.get(BOB)?.[0]).toBeInstanceOf(Y.GC);
      Y.applyUpdate(
        bob,
        encodeStateWithoutPending(server, Y.encodeStateVector(bob)),
      );
      expect(text(bob)).toBe("Hi some text");

      expect(await reconnect(bob, acknowledged)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 0, kind: "gc" }]);
      expect(logged("ws_update_overlap")).toMatchObject([{ kind: "gc" }]);
      reissueClocks(bob, hints[0], { acknowledged });
      expect(await reconnect(bob, acknowledged)).toBe("ok");
      for (const doc of [server, viewer, bob])
        expect(text(doc)).toBe("Hi some text");
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      done();
    }
  });
});

describe("a concurrent attribute write that wins over the session's (#444)", () => {
  /** A higher and a lower client id than Bob's. */
  const WINNER = BOB + 100;
  const LOSER = BOB - 100;

  const heading = (doc: Y.Doc) =>
    doc.getXmlFragment("default").get(0) as Y.XmlElement;

  /**
   * Bob and someone else set the title's `id` at once, each from the base
   * state. The server takes the other's write first, so it collects Bob's
   * as it lands, and Hocus merges what one turn broadcasts into one frame.
   */
  function race(bob = clientOf(BOB, fuzzBase()), other = WINNER) {
    const server = clientOf(NOBODY, fuzzBase());
    const peer = clientOf(other, fuzzBase());
    const own = captured(bob, () => heading(bob).setAttribute("id", "bob"));
    const theirs = captured(peer, () =>
      heading(peer).setAttribute("id", "peer"),
    );
    const frame = captured(server, () => {
      Y.applyUpdate(server, theirs);
      Y.applyUpdate(server, own);
    });
    return { server, bob, frame };
  }

  /** Bob's `id` entry: the item at his first clock. */
  const bobEntry = (bob: Y.Doc) => bob.store.clients.get(BOB)?.[0] as Y.Item;

  /** A map entry at the heading's `key`, from the base state. */
  const entry = (
    client: number,
    parent: Y.ID,
    content: Content,
    key = "id",
  ) => ({
    client,
    clock: 0,
    structs: [
      {
        kind: "item" as const,
        parent: { client: parent.client, clock: parent.clock },
        parentSub: key,
        content,
      },
    ],
  });

  it("is no squat: Bob's collected entry comes in the frame that overwrites it", () => {
    const { server, bob, frame } = race();
    // The server collected Bob's entry as it landed.
    expect(bobEntry(server).content).toBeInstanceOf(Y.ContentDeleted);
    expect(bobEntry(bob).deleted).toBe(false);
    expect(squattedClock(bob, frame, new Map())).toBeNull();
    Y.applyUpdate(bob, frame);
    expect(bobEntry(bob).deleted).toBe(true);
    for (const doc of [bob, server])
      expect(heading(doc).getAttribute("id")).toBe("peer");
    expect(Y.encodeStateVector(bob)).toEqual(Y.encodeStateVector(server));
  });

  it("is no squat through verifyOnSync: Bob keeps his id and nothing is re-issued", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      // His own write is still on its way to the server.
      const { frame } = race(bob);
      tab.provider.onMessage({ data: hocusSync(2, frame) });
      expect(bob.clientID).toBe(BOB);
      expect(heading(bob).getAttribute("id")).toBe("peer");
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("still a squat without an entry that wins: collected, deleted, nothing over it", () => {
    const { bob } = race();
    const parent = (bobEntry(bob).parent as Y.XmlElement)._item?.id as Y.ID;
    const plant = encodeUpdate(
      [entry(BOB, parent, { k: "deleted", len: 1 })],
      [{ client: BOB, ranges: [[0, 1]] }],
    );
    expect(squattedClock(bob, plant, new Map())).toEqual({
      client: BOB,
      clock: 0,
    });
  });

  it("still a squat when the other entry sorts before Bob's, or sits at another key", () => {
    const { bob } = race();
    const parent = (bobEntry(bob).parent as Y.XmlElement)._item?.id as Y.ID;
    const collected = entry(BOB, parent, { k: "deleted", len: 1 });
    const ds = [{ client: BOB, ranges: [[0, 1]] as [number, number][] }];
    for (const other of [
      entry(LOSER, parent, { k: "any", vals: ["x"] }),
      entry(WINNER, parent, { k: "any", vals: ["x"] }, "data-toc-id"),
    ])
      expect(
        squattedClock(bob, encodeUpdate([collected, other], ds), new Map()),
      ).toEqual({ client: BOB, clock: 0 });
  });

  it("still a squat when the frame doesn't delete Bob's entry", () => {
    const { bob } = race();
    const parent = (bobEntry(bob).parent as Y.XmlElement)._item?.id as Y.ID;
    const plant = encodeUpdate([
      entry(BOB, parent, { k: "deleted", len: 1 }),
      entry(WINNER, parent, { k: "any", vals: ["x"] }),
    ]);
    expect(squattedClock(bob, plant, new Map())).toEqual({
      client: BOB,
      clock: 0,
    });
  });

  it("still a squat when the other item is the first text in the value Bob overwrote (#459 review)", () => {
    // A root map key holds an empty `Y.Text` P, and Bob overwrites the key:
    // his entry's origin is P. Text inserted first into P has P as its
    // parent and no origin: another anchor, which once shared P's index key.
    const base = new Y.Doc();
    base.clientID = NOBODY;
    base.getMap("m").set("k", new Y.Text());
    const bob = clientOf(BOB, Y.encodeStateAsUpdate(base));
    bob.getMap("m").set("k", "bob");
    const p = bobEntry(bob).origin as Y.ID;
    expect(p.client).toBe(NOBODY);
    const plant = encodeUpdate(
      [
        {
          client: BOB,
          clock: 0,
          structs: [
            { kind: "item", origin: p, content: { k: "deleted", len: 1 } },
          ],
        },
        {
          client: WINNER,
          clock: 0,
          structs: [
            {
              kind: "item",
              parent: { client: p.client, clock: p.clock },
              content: { k: "string", s: "y" },
            },
          ],
        },
      ],
      [{ client: BOB, ranges: [[0, 1]] }],
    );
    expect(squattedClock(bob, plant, new Map())).toEqual({
      client: BOB,
      clock: 0,
    });
  });

  it("still a squat for text: only a map entry is overwritten", () => {
    const bob = clientOf(BOB, fuzzBase());
    paragraphText(bob).insert(0, "x");
    const own = bobEntry(bob);
    const origin = own.origin;
    const right = own.rightOrigin;
    const at = (client: number, content: Content) => ({
      client,
      clock: 0,
      structs: [
        {
          kind: "item" as const,
          ...(origin ? { origin } : {}),
          ...(right ? { rightOrigin: right } : {}),
          content,
        },
      ],
    });
    const plant = encodeUpdate(
      [at(BOB, { k: "deleted", len: 1 }), at(WINNER, { k: "string", s: "y" })],
      [{ client: BOB, ranges: [[0, 1]] }],
    );
    expect(squattedClock(bob, plant, new Map())).toEqual({
      client: BOB,
      clock: 0,
    });
  });
});

describe("overlap hints", () => {
  it("round-trip, and other payloads are not hints", () => {
    const hint = { client: 4_294_967_295, clock: 12 };
    expect(parseOverlapHint(encodeOverlapHint(hint))).toEqual(hint);
    for (const payload of [
      "",
      "asset:abc",
      "{}",
      '{"type":"tinydocy:update_overlap","client":-1,"clock":0}',
      '{"type":"tinydocy:update_overlap","client":1,"clock":0.5}',
      '{"type":"tinydocy:update_overlap","client":4294967296,"clock":0}',
      '{"type":"other","client":1,"clock":0} tinydocy:update_overlap',
      "tinydocy:update_overlap{",
    ])
      expect(parseOverlapHint(payload)).toBeNull();
  });

  it("presence follows the document's client id", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalState({ user: { name: "Bob" } });
    const before = awareness.clientID;
    doc.clientID = before + 1;
    followClientId(awareness, doc);
    expect(awareness.clientID).toBe(before + 1);
    expect(awareness.getStates().get(before + 1)).toEqual({
      user: { name: "Bob" },
    });
    expect(awareness.getStates().has(before)).toBe(false);
    awareness.destroy();
  });
});

describe("a page reload with offline edits meets other collected plants (#421, #422)", () => {
  const FORGER = 4444;
  const shapes: [string, (server: Y.Doc, length: number) => Uint8Array[]][] = [
    [
      "collected by the server in the same update",
      (server, length) => [collectedByServer(server, BOB, length)],
    ],
    [
      "written in a paragraph deleted later",
      (server, length) => {
        const attacker = attackerOf(server);
        const fragment = attacker.getXmlFragment("default");
        const written = captured(attacker, () => {
          const paragraph = new Y.XmlElement("paragraph");
          fragment.push([paragraph]);
          attacker.clientID = BOB;
          paragraph.insert(0, [new Y.XmlText("z".repeat(length))]);
          attacker.clientID = ATTACKER;
        });
        return [
          written,
          captured(attacker, () => fragment.delete(fragment.length - 1, 1)),
        ];
      },
    ],
    [
      "a forged map entry the guard collects",
      (_server, length) => [
        encodeUpdate([
          {
            client: BOB,
            clock: 1,
            structs: [
              {
                kind: "item",
                rightOrigin: { client: FORGER, clock: 1 },
                content: { k: "string", s: "z".repeat(length) },
              },
            ],
          },
        ]),
        encodeUpdate([
          {
            client: FORGER,
            clock: 0,
            structs: [
              {
                kind: "item",
                origin: { client: 11, clock: 7 },
                content: { k: "any", vals: [5] },
              },
              {
                kind: "item",
                origin: { client: FORGER, clock: 0 },
                content: { k: "any", vals: [6] },
              },
            ],
          },
        ]),
      ],
    ],
  ];
  for (const [name, plant] of shapes)
    for (const length of [1, 2, 3, 4, 1000])
      it(`${name}, ${length} clocks: nothing he typed offline is lost`, async () => {
        const { server, viewer, send, reconnect, hints, done } = await hub();
        const device = new FakeLocks();
        const store = new LocalDocStore(createMemoryBackend(), "ws.example");
        try {
          await discardedLoad(store, device, send, "Hi ");
          for (const update of plant(server, length)) await send(update);
          const [resumed] = await restoredTabs(store, device, [LATE]);
          if ((await reconnect(resumed.doc, resumed.acknowledged)) !== "ok") {
            expect(hints[0]?.client).toBe(BOB);
            reissueClocks(resumed.doc, hints[0], {
              acknowledged: resumed.acknowledged,
            });
            expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
              "ok",
            );
          }
          const typed = captured(resumed.doc, () =>
            paragraphText(resumed.doc).insert(13, "there"),
          );
          expect(await send(typed)).toBe("ok");
          for (const doc of [server, viewer, resumed.doc])
            expect(text(doc)).toBe("some textaHi there");
        } finally {
          done();
        }
      });
});

/** A Hocus sync frame: step 0 (sync step 1), 1 (sync step 2) or 2 (update). */
function hocusSync(step: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, FUZZ_DOCUMENT);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarUint(encoder, step);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/** A Hocus stateless frame (type 5). */
function hocusStateless(payload: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, FUZZ_DOCUMENT);
  encoding.writeVarUint(encoder, 5);
  encoding.writeVarString(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/** Hocus's acknowledgement of an applied update (sync status, type 8). */
function hocusApplied(applied = true): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, FUZZ_DOCUMENT);
  encoding.writeVarUint(encoder, 8);
  encoding.writeVarInt(encoder, applied ? 1 : 0);
  return encoding.toUint8Array(encoder);
}

type Hub = Awaited<ReturnType<typeof hub>>;

/** What a session's provider sends, in order. */
type Outgoing =
  | { kind: "update"; update: Uint8Array }
  | { kind: "stateless"; payload: string }
  | { kind: "step1" };

/**
 * A session's provider over `h`, shaped like a real one for
 * `verifyOnSync`: the server's frames go through its `onMessage`, which
 * answers a sync step 1 with the session's sync step 2, counts down on an
 * acknowledgement, emits stateless payloads and applies everything else;
 * while connected it gets every broadcast. Its frames wait for
 * {@link flush}; the server handles them in order, acknowledges each update
 * it applies, echoes sync checks (unless `oldServer`), and a refusal
 * closes it (frames after it are never handled).
 *
 * `queue`: updates made while disconnected wait, as HocuspocusProvider's
 * socket queues them, and go out on the next connect after its count is
 * reset to 1, ahead of the session's sync step 2.
 *
 * `readOnly`: the server refuses every update without closing, as Hocus
 * does on a read-only connection, and still echoes checks.
 *
 * `oldServer` is read as each check is handled, so a test can roll the
 * server forward between connections.
 *
 * `wire`: the provider also shows what a real one does on its socket, so
 * the session can count acknowledgements (`check-overtake.ts`, #464): a
 * socket per connection, the frames it queued while down, and an
 * `outgoingMessage` event for every frame it sends. Without it the count
 * is unknown, and only the slow sign tells a server that never echoes.
 */
function liveTab(
  h: Hub,
  doc: Y.Doc,
  acknowledged: AcknowledgedClocks = new Map(),
  options: {
    queue?: boolean;
    oldServer?: boolean;
    readOnly?: boolean;
    wire?: boolean;
  } = {},
) {
  const { queue = false, readOnly = false, wire = false } = options;
  type Listener = (payload: never) => void;
  const listeners = new Map<string, Set<Listener>>();
  const emit = (event: string, payload: unknown) => {
    for (const listener of listeners.get(event) ?? [])
      (listener as (payload: unknown) => void)(payload);
  };
  let outbox: Outgoing[] = [];
  let queued: Outgoing[] = [];
  let connection: ReturnType<Hub["connect"]> | null = null;
  /** A frame's bytes, as the provider encodes it. */
  const bytesOf = (item: Outgoing): Uint8Array => {
    if (item.kind === "update") return hocusSync(2, item.update);
    if (item.kind === "stateless") return hocusStateless(item.payload);
    return hocusSync(0, Y.encodeStateVector(doc));
  };
  /** The socket, while `wire`: one per connection, closed with it. */
  let socket: { readyState: number } | null = null;
  const post = (item: Outgoing) => {
    if (wire) {
      const encoder = encoding.createEncoder();
      encoding.writeUint8Array(encoder, bytesOf(item));
      emit("outgoingMessage", { message: { encoder } });
    }
    if (connection) outbox.push(item);
    else if (queue) queued.push(item);
  };
  const provider = {
    configuration: wire
      ? {
          websocketProvider: {
            get webSocket() {
              return socket;
            },
            get messageQueue() {
              return queued.map(bytesOf);
            },
          },
        }
      : undefined,
    isAttached: true,
    isSynced: false,
    effectiveName: FUZZ_DOCUMENT,
    awareness: new Awareness(doc),
    unsyncedChanges: 0,
    stateless: [] as string[],
    setUnsynced(number: number) {
      provider.unsyncedChanges = number;
      emit("unsyncedChanges", { number });
    },
    incrementUnsyncedChanges() {
      provider.setUnsynced(provider.unsyncedChanges + 1);
    },
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    },
    off(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener);
    },
    /** An update frame, or the session's own sync step 1 (no update). */
    send(_message: unknown, { update }: { update?: Uint8Array }) {
      post(update ? { kind: "update", update } : { kind: "step1" });
    },
    sendStateless(payload: string) {
      post({ kind: "stateless", payload });
    },
    forceSync() {
      provider.setUnsynced(1);
      post({ kind: "step1" });
    },
    onMessage(event: { data: Uint8Array }) {
      const decoder = decoding.createDecoder(event.data);
      decoding.readVarString(decoder);
      const type = decoding.readVarUint(decoder);
      emit("message", { event });
      if (type === 8) {
        provider.setUnsynced(Math.max(0, provider.unsyncedChanges - 1));
        return;
      }
      if (type === 5) {
        const payload = decoding.readVarString(decoder);
        provider.stateless.push(payload);
        emit("stateless", { payload });
        return;
      }
      const step = decoding.readVarUint(decoder);
      const payload = decoding.readVarUint8Array(decoder);
      if (step === 0) {
        // A real provider's reply carries an empty encoder of its own.
        if (wire)
          emit("outgoingMessage", {
            message: { encoder: encoding.createEncoder() },
          });
        outbox.push({
          kind: "update",
          update: Y.encodeStateAsUpdate(doc, payload),
        });
        return;
      }
      Y.applyUpdate(doc, payload, provider);
      if (step === 1) provider.isSynced = true;
    },
  };
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === provider) return;
    provider.incrementUnsyncedChanges();
    post({ kind: "update", update });
  });
  const broadcast = (update: Uint8Array) => {
    if (connection) provider.onMessage({ data: hocusSync(2, update) });
  };
  const unsubscribe = h.onBroadcast(broadcast);
  const stop = verifyOnSync(provider as never, doc, acknowledged, {
    onStuck: () => emit("stuck", null),
  });
  /** A forced close (no message for too long) emits only `disconnect`. */
  const close = (reason: string, event: "close" | "disconnect" = "close") => {
    connection = null;
    if (socket) socket.readyState = 3;
    outbox = [];
    provider.isSynced = false;
    emit(event, { event: { reason } });
  };
  /**
   * Hocus answers a sync step 1 with its own sync step 1 and its sync step
   * 2, both encoded at once; the step 1 arrives first.
   */
  const answerStep1 = async () => {
    const step1 = hocusSync(0, Y.encodeStateVector(h.server));
    const step2 = hocusSync(
      1,
      encodeStateWithoutPending(h.server, Y.encodeStateVector(doc)),
    );
    provider.onMessage({ data: step1 });
    // The re-send and check, queued right after the session's sync step 2.
    await Promise.resolve();
    provider.onMessage({ data: step2 });
  };
  const connect = async () => {
    const own = h.connect((payload) => {
      if (connection === own)
        provider.onMessage({ data: hocusStateless(payload) });
    });
    connection = own;
    if (wire) socket = { readyState: 1 };
    provider.isSynced = false;
    emit("open", {});
    provider.setUnsynced(1);
    outbox = queued;
    queued = [];
    await answerStep1();
  };
  /** The server handles the session's frames in order (`limit` of them). */
  const flush = async (limit = Number.POSITIVE_INFINITY): Promise<Sent> => {
    for (; limit > 0 && outbox.length > 0 && connection; limit--) {
      const item = outbox.shift() as Outgoing;
      if (item.kind === "step1") {
        await answerStep1();
        continue;
      }
      if (item.kind === "stateless") {
        if (!options.oldServer)
          await h.frame(hocusStateless(item.payload), connection);
        continue;
      }
      if (readOnly) {
        provider.onMessage({ data: hocusApplied(false) });
        continue;
      }
      const result = await h.send(item.update, connection);
      if (result !== "ok") {
        close(result);
        return result;
      }
      provider.onMessage({ data: hocusApplied() });
    }
    return "ok";
  };
  const reconnect = async () => {
    await connect();
    return flush();
  };
  return {
    doc,
    acknowledged,
    provider,
    connect,
    flush,
    reconnect,
    /** Frames sent and not handled yet. */
    pending: () => outbox.length,
    /** The nonces of the checks sent and not handled yet. */
    checks: () =>
      outbox.flatMap((item) => {
        const nonce =
          item.kind === "stateless" ? parseSyncCheck(item.payload) : null;
        return nonce ? [nonce] : [];
      }),
    /**
     * A detach and attach on an open socket: it opens, with no close. The
     * provider marks itself attached only after that `open`.
     */
    reattach: () => {
      provider.isAttached = false;
      emit("open", {});
      provider.isAttached = true;
    },
    /** The server answers the session's sync step 1 (after a `reattach`). */
    answerStep1,
    disconnect: () => close(""),
    forceClose: () => close("forced", "disconnect"),
    /** As `collab-session` recovers from a hinted refusal, then rejoins. */
    async recover(): Promise<Sent> {
      const hint = h.hints.at(-1) as OverlapHint;
      await claimClientId(doc, acknowledged, hint.client, provider.awareness);
      reissueClocks(doc, hint, {
        awareness: provider.awareness,
        acknowledged,
      });
      return reconnect();
    },
    stop() {
      stop();
      unsubscribe();
      provider.awareness.destroy();
    },
  };
}

/**
 * Text of `length` clocks under `victim`'s id at its next clock, in a
 * paragraph of the attacker's own that stays live: written, then only
 * that text deleted (`deleted`), as one update or two.
 */
function deletedTextPlant(
  server: Y.Doc,
  victim: number,
  length: number,
): { written: Uint8Array; deleted: Uint8Array } {
  const attacker = attackerOf(server);
  const inside = new Y.XmlText();
  const written = captured(attacker, () => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [inside]);
    attacker.getXmlFragment("default").push([paragraph]);
    attacker.clientID = victim;
    inside.insert(0, "z".repeat(length));
    attacker.clientID = ATTACKER;
  });
  const deleted = captured(attacker, () => inside.delete(0, length));
  return { written, deleted };
}

/** Everything but the attacker's emptied paragraph, which stays. */
const blocks = (doc: Y.Doc) => doc.getXmlFragment("default").toString();

/**
 * Bob types "Hi " and loses it: `offline`, typed after the socket closed;
 * otherwise sent on the open socket and lost with it (in flight), which
 * only the re-send's check can tell from a squat (#442).
 */
function typeAndDrop(tab: ReturnType<typeof liveTab>, offline: boolean) {
  if (offline) tab.disconnect();
  paragraphText(tab.doc).insert(0, "Hi ");
  if (!offline) tab.disconnect();
}

describe("deletes over a reconnect's own unverified clocks (#428)", () => {
  for (const length of [3, 20])
    it(`deleted text planted at Bob's offline clocks, in a paragraph of the attacker's own: re-issued at the sync, nothing lost (${length} clocks)`, async () => {
      const h = await hub();
      const bob = clientOf(BOB, fuzzBase());
      const tab = liveTab(h, bob);
      try {
        expect(await tab.reconnect()).toBe("ok");
        typeAndDrop(tab, true);
        const { written, deleted } = deletedTextPlant(h.server, BOB, length);
        expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");

        // He never sent those clocks (#442): no refusal needed.
        await tab.connect();
        expect(bob.clientID).not.toBe(BOB);
        expect(await tab.flush()).toBe("ok");
        expect(h.hints).toEqual([]);
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("Hi some text");
        expect(blocks(bob)).toBe(blocks(h.server));
        expect(blocks(h.viewer)).toBe(blocks(h.server));
        expect(compareFreshClient(h.server)).toBe("same");
      } finally {
        tab.stop();
        h.done();
      }
    });

  for (const length of [3, 20])
    it(`deleted text planted over Bob's frames lost in flight: held, re-issued, nothing lost (${length} clocks)`, async () => {
      const h = await hub();
      const bob = clientOf(BOB, fuzzBase());
      const tab = liveTab(h, bob);
      try {
        expect(await tab.reconnect()).toBe("ok");
        paragraphText(bob).insert(9, "a");
        expect(await tab.flush()).toBe("ok");
        expect(tab.acknowledged.get(BOB)).toBe(1);
        typeAndDrop(tab, false);
        const { written, deleted } = deletedTextPlant(h.server, BOB, length);
        expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");

        await tab.connect();
        // Sync step 2 carried only the delete over his lost clocks.
        expect(text(bob)).toBe("Hi some texta");
        expect(await tab.flush()).toBe("update_overlap");
        expect(h.hints).toEqual([{ client: BOB, clock: 1 }]);
        expect(h.logged("ws_update_overlap")).toMatchObject([
          { kind: "placement" },
        ]);
        expect(text(bob)).toBe("Hi some texta");
        expect(await tab.recover()).toBe("ok");
        expect(bob.clientID).not.toBe(BOB);
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("Hi some texta");
        expect(blocks(bob)).toBe(blocks(h.server));
        expect(blocks(h.viewer)).toBe(blocks(h.server));
        expect(compareFreshClient(h.server)).toBe("same");

        paragraphText(bob).insert(3, "all ");
        expect(await tab.flush()).toBe("ok");
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("Hi all some texta");
      } finally {
        tab.stop();
        h.done();
      }
    });

  it("a peer's delete whose acknowledgement the dropped socket lost applies once the re-send passes", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      // Applied on the server; the acknowledgement is lost with the socket.
      expect(
        await h.send(captured(bob, () => paragraphText(bob).insert(0, "Hi "))),
      ).toBe("ok");
      expect(tab.acknowledged.get(BOB) ?? 0).toBe(0);
      tab.disconnect();
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(0, 3))),
      ).toBe("ok");
      expect(text(h.server)).toBe("some text");

      await tab.connect();
      // Held while his re-send is checked...
      expect(text(bob)).toBe("Hi some text");
      expect(await tab.flush()).toBe("ok");
      // ...and applied once it passed.
      expect(h.hints).toEqual([]);
      expect(h.logged("ws_update_overlap")).toEqual([]);
      expect(bob.clientID).toBe(BOB);
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text");
      expect(tab.acknowledged.get(BOB)).toBe(3);
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("a plant's delete racing the reconnect is held as it arrives", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      typeAndDrop(tab, false);
      const { written, deleted } = deletedTextPlant(h.server, BOB, 3);
      expect(await h.send(written)).toBe("ok");
      // The server's sync frames go out before the delete lands; its
      // broadcast reaches Bob before his own frames reach the server.
      await tab.connect();
      expect(await h.send(deleted)).toBe("ok");
      expect(text(bob)).toBe("Hi some text");
      expect(await tab.flush()).toBe("update_overlap");
      expect(h.hints).toEqual([{ client: BOB, clock: 0 }]);
      expect(await tab.recover()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("Hi some text");
      expect(blocks(bob)).toBe(blocks(h.server));
      expect(compareFreshClient(h.server)).toBe("same");
    } finally {
      tab.stop();
      h.done();
    }
  });

  /** `setTimeout` captured: each wait runs only when a test says so. */
  function heldTimers() {
    const timers: [() => void, number][] = [];
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms: number,
    ) => {
      timers.push([run, ms]);
      return 0;
    }) as never);
    return {
      /** Runs the last wait, which must be `ms` long. */
      fire(ms: number) {
        const wait = timers.pop();
        expect(wait?.[1]).toBe(ms);
        timers.length = 0;
        wait?.[0]();
      },
      restore: () => spy.mockRestore(),
    };
  }

  /**
   * Bob's frame "Hi " lands, its acknowledgement is lost with the socket,
   * and a peer deletes it while he's away: the honest case.
   */
  async function lostAcknowledgement(h: Hub, tab: ReturnType<typeof liveTab>) {
    const bob = tab.doc;
    expect(await tab.reconnect()).toBe("ok");
    expect(
      await h.send(captured(bob, () => paragraphText(bob).insert(0, "Hi "))),
    ).toBe("ok");
    tab.disconnect();
    const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
    expect(
      await h.send(captured(peer, () => paragraphText(peer).delete(0, 3))),
    ).toBe("ok");
  }

  /**
   * Flushes, then runs each wait for an echo in turn, each twice as long,
   * flushing after it, until the session gives up waiting: the server
   * answers every re-sync, and (when it never echoes) no check.
   */
  async function waitOut(
    tab: ReturnType<typeof liveTab>,
    timers: ReturnType<typeof heldTimers>,
    each: () => void = () => {},
  ) {
    for (let round = 0; round <= HOLD_RESYNCS; round++) {
      expect(await tab.flush()).toBe("ok");
      each();
      timers.fire(HOLD_TIMEOUT_MS * 2 ** round);
    }
  }

  it("a Hocus older than #434, which never echoes: re-synced, then as before #434, never paused (#443)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    // A Hocus rolled back alone: it ignores checks.
    const tab = liveTab(h, bob, new Map(), { oldServer: true });
    let stuck = 0;
    tab.provider.on("stuck", () => stuck++);
    const timers = heldTimers();
    try {
      await lostAcknowledgement(h, tab);
      await tab.connect();
      // The re-send passes, but nothing says so: each sync brings the
      // delete again, and it stays held.
      await waitOut(tab, timers, () => {
        expect(text(bob)).toBe("Hi some text");
        expect(stuck).toBe(0);
      });
      // It answered every re-sync and never a check: it doesn't echo. One
      // more sync brings the delete, which now applies as it comes.
      expect(tab.pending()).toBe(1);
      expect(await tab.flush()).toBe("ok");
      expect(stuck).toBe(0);
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text");
      expect(bob.clientID).toBe(BOB);
      expect(h.hints).toEqual([]);
      // Acknowledged by the provider's count, as before #434.
      expect(tab.acknowledged.get(BOB)).toBe(3);
      paragraphText(bob).insert(9, "!");
      expect(await tab.flush()).toBe("ok");
      expect(tab.acknowledged.get(BOB)).toBe(4);
      // Nothing more is waited for on this connection.
      expect(text(h.server)).toBe("some text!");
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a Hocus older than #434 with nothing held: its clocks are still acknowledged, so the next reconnect re-sends nothing (#443)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true });
    let stuck = 0;
    tab.provider.on("stuck", () => stuck++);
    const timers = heldTimers();
    try {
      await tab.connect();
      paragraphText(bob).insert(0, "Hi ");
      await waitOut(tab, timers);
      expect(await tab.flush()).toBe("ok");
      expect(stuck).toBe(0);
      expect(tab.acknowledged.get(BOB)).toBe(3);
      expect(
        unverifiedRuns(
          bob,
          Y.decodeStateVector(Y.encodeStateVector(h.server)),
          tab.acknowledged,
        ),
      ).toBeNull();
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  for (const offline of [true, false])
    it(`a Hocus older than #434 under the attack: ${offline ? "clocks never sent are re-issued at the sync (#442)" : "over frames lost in flight, the refusal still comes first"}, and nothing is lost (#443)`, async () => {
      const h = await hub();
      const bob = clientOf(BOB, fuzzBase());
      const tab = liveTab(h, bob, new Map(), { oldServer: true });
      try {
        expect(await tab.reconnect()).toBe("ok");
        typeAndDrop(tab, offline);
        const { written, deleted } = deletedTextPlant(h.server, BOB, 3);
        expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
        await tab.connect();
        expect(text(bob)).toBe("Hi some text");
        if (offline) {
          // Caught before any frame of his goes out: no echo needed.
          expect(bob.clientID).not.toBe(BOB);
          expect(await tab.flush()).toBe("ok");
          expect(h.hints).toEqual([]);
        } else {
          expect(await tab.flush()).toBe("update_overlap");
          expect(text(bob)).toBe("Hi some text");
          expect(await tab.recover()).toBe("ok");
        }
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("Hi some text");
        expect(compareFreshClient(h.server)).toBe("same");
      } finally {
        tab.stop();
        h.done();
      }
    });

  it("one echo on a connection rules the fallback out, however many checks go unanswered after it (#443)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true });
    const timers = heldTimers();
    try {
      await tab.connect();
      const [first] = tab.checks();
      expect(await tab.flush()).toBe("ok");
      timers.fire(HOLD_TIMEOUT_MS);
      expect(await tab.flush()).toBe("ok");
      // The first check is echoed late; no other is.
      tab.provider.onMessage({
        data: hocusStateless(encodeSyncChecked(first)),
      });
      // The wait armed before the echo is twice as long; the count of
      // unanswered checks started again at the echo.
      timers.fire(HOLD_TIMEOUT_MS * 2);
      for (let round = 1; round <= HOLD_RESYNCS; round++) {
        expect(await tab.flush()).toBe("ok");
        timers.fire(HOLD_TIMEOUT_MS * 2 ** round);
      }
      // Given up waiting, but no fallback: no sync goes out.
      expect(tab.pending()).toBe(0);
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("each connection waits for its own re-syncs before it is taken for one older than #434 (#443)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true });
    const timers = heldTimers();
    try {
      await tab.connect();
      for (let round = 0; round < HOLD_RESYNCS; round++) {
        expect(await tab.flush()).toBe("ok");
        timers.fire(HOLD_TIMEOUT_MS * 2 ** round);
      }
      tab.disconnect();
      // A new connection starts again at the first wait.
      await tab.connect();
      timers.fire(HOLD_TIMEOUT_MS);
      expect(tab.pending()).toBeGreaterThan(0);
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  /**
   * What `tab`'s session sends from now on: syncs (a fallback's re-sync
   * among them) and empty updates (the frame right after a watched check).
   */
  function watchSends(tab: ReturnType<typeof liveTab>) {
    const sent = { syncs: 0, empty: 0 };
    const send = tab.provider.send.bind(tab.provider);
    tab.provider.send = (message, args) => {
      if (!args.update) sent.syncs += 1;
      else if (args.update.length === 2 && args.update.every((b) => b === 0))
        sent.empty += 1;
      send(message, args);
    };
    return sent;
  }

  it("a Hocus older than #434: an acknowledgement overtakes the check's echo, so the session falls back at once (#464)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true, wire: true });
    let stuck = 0;
    tab.provider.on("stuck", () => stuck++);
    const timers = heldTimers();
    try {
      await lostAcknowledgement(h, tab);
      const sent = watchSends(tab);
      await tab.connect();
      // The check, then an empty update right behind it.
      expect(tab.checks()).toHaveLength(1);
      expect(sent.empty).toBe(1);
      expect(text(bob)).toBe("Hi some text");
      // The server ignores the check and acknowledges the update: no wait
      // has to run out. The session syncs again at once, holding nothing,
      // and the sync brings the delete.
      expect(await tab.flush()).toBe("ok");
      expect(sent.syncs).toBe(1);
      expect(stuck).toBe(0);
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text");
      expect(bob.clientID).toBe(BOB);
      expect(h.hints).toEqual([]);
      expect(tab.acknowledged.get(BOB)).toBe(3);
      // Nothing more is watched on this connection.
      paragraphText(bob).insert(9, "!");
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 1, empty: 1 });
      expect(tab.acknowledged.get(BOB)).toBe(4);
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a current Hocus: the echo comes before any later frame's acknowledgement, so the session never falls back (#464)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { wire: true });
    const timers = heldTimers();
    try {
      await lostAcknowledgement(h, tab);
      const sent = watchSends(tab);
      await tab.connect();
      // Typed at the end while the check is on its way: more frames behind
      // it (the delete of "Hi " is still held).
      paragraphText(bob).insert(12, "!");
      paragraphText(bob).insert(13, "?");
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 0, empty: 1 });
      // The echo applied the held delete.
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text!?");
      expect(tab.acknowledged.get(BOB)).toBe(5);
      // One echo on the connection: no later check is watched.
      tab.disconnect();
      await tab.connect();
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 0, empty: 2 });
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  for (const oldServer of [false, true])
    it(`a check lost with its socket: the next socket counts the frames it queued, and ${oldServer ? "a Hocus older than #434 is told at once" : "a current Hocus is never taken for one"} (#464)`, async () => {
      const h = await hub();
      const bob = clientOf(BOB, fuzzBase());
      const tab = liveTab(h, bob, new Map(), {
        oldServer,
        queue: true,
        wire: true,
      });
      const timers = heldTimers();
      try {
        expect(await tab.reconnect()).toBe("ok");
        const sent = watchSends(tab);
        // A sync whose check never reaches the server.
        tab.disconnect();
        await tab.connect();
        tab.disconnect();
        // Typed offline: queued, and acknowledged on the next connection
        // ahead of its check.
        paragraphText(bob).insert(0, "Hi ");
        paragraphText(bob).insert(3, "there ");
        await tab.connect();
        expect(tab.checks()).toHaveLength(1);
        expect(await tab.flush()).toBe("ok");
        expect(sent.syncs).toBe(oldServer ? 1 : 0);
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("Hi there some text");
      } finally {
        timers.restore();
        tab.stop();
        h.done();
      }
    });

  it("a forced close emits only disconnect: the next socket still counts, and a Hocus older than #434 is told at once (#494 re-check)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true, wire: true });
    const timers = heldTimers();
    try {
      expect(await tab.reconnect()).toBe("ok");
      const sent = watchSends(tab);
      tab.forceClose();
      await tab.connect();
      expect(tab.checks()).toHaveLength(1);
      expect(sent.empty).toBe(1);
      expect(await tab.flush()).toBe("ok");
      expect(sent.syncs).toBe(1);
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a detach and attach on an open socket mid-check: the old connection's acknowledgements still count (#464)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { wire: true });
    const timers = heldTimers();
    try {
      expect(await tab.reconnect()).toBe("ok");
      const sent = watchSends(tab);
      // A frame in flight as the session re-attaches: its acknowledgement
      // comes after the new connection's check went out.
      paragraphText(bob).insert(0, "Hi ");
      tab.reattach();
      await tab.answerStep1();
      expect(tab.checks()).toHaveLength(1);
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 0, empty: 1 });
      expect(text(h.server)).toBe("Hi some text");
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a read-only connection gets no empty update, which it would refuse (#464)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { readOnly: true, wire: true });
    Object.assign(tab.provider, { authorizedScope: "readonly" });
    const timers = heldTimers();
    try {
      const sent = watchSends(tab);
      await tab.connect();
      expect(tab.checks()).toHaveLength(1);
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 0, empty: 0 });
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("without a socket to count on, only the slow sign tells a Hocus older than #434 (#443, #464)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { oldServer: true });
    const timers = heldTimers();
    try {
      const sent = watchSends(tab);
      await tab.connect();
      expect(await tab.flush()).toBe("ok");
      expect(sent).toEqual({ syncs: 0, empty: 0 });
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a slow echo's re-sync keeps the count of frames in flight, so the session never looks saved early (#443 review)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    const timers = heldTimers();
    // `collab-session` takes a count of 0 as saved (its dirty flag).
    const savedEarly: string[] = [];
    let typed = false;
    tab.provider.on("unsyncedChanges", (({ number }: { number: number }) => {
      if (typed && number === 0 && !text(h.server).startsWith("Hi "))
        savedEarly.push(text(h.server));
    }) as never);
    try {
      expect(await tab.reconnect()).toBe("ok");
      tab.disconnect();
      await tab.connect();
      // Typed while the check is on its way: a frame in flight.
      paragraphText(bob).insert(0, "Hi ");
      typed = true;
      // The echo is late: the session syncs again.
      timers.fire(HOLD_TIMEOUT_MS);
      expect(tab.provider.unsyncedChanges).toBeGreaterThan(1);
      expect(await tab.flush()).toBe("ok");
      expect(savedEarly).toEqual([]);
      expect(tab.provider.unsyncedChanges).toBe(0);
      expect(text(h.server)).toBe("Hi some text");
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("the fallback lasts one connection: rolled forward, the next reconnect holds the plant's delete again (#443)", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const options = { oldServer: true };
    const tab = liveTab(h, bob, new Map(), options);
    const timers = heldTimers();
    try {
      await tab.connect();
      paragraphText(bob).insert(9, "a");
      await waitOut(tab, timers);
      expect(await tab.flush()).toBe("ok");
      expect(tab.acknowledged.get(BOB)).toBe(1);
      timers.restore();
      options.oldServer = false;
      // A plant over frames lost in flight: only the held delete and the
      // re-send's check catch it (clocks never sent are re-issued at the
      // sync, echo or not).
      typeAndDrop(tab, false);
      const { written, deleted } = deletedTextPlant(h.server, BOB, 3);
      expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
      await tab.connect();
      expect(text(bob)).toBe("Hi some texta");
      expect(await tab.flush()).toBe("update_overlap");
      expect(text(bob)).toBe("Hi some texta");
      expect(await tab.recover()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("Hi some texta");
      expect(compareFreshClient(h.server)).toBe("same");
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a slow uplink: the wait runs out, the session syncs again, and the late echo still applies the honest delete", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    const timers = heldTimers();
    try {
      await lostAcknowledgement(h, tab);
      await tab.connect();
      // Nothing reached the server yet: dropped, and a sync step 1 queued.
      timers.fire(HOLD_TIMEOUT_MS);
      expect(text(bob)).toBe("Hi some text");
      // The uplink catches up: the re-send passes, its check is echoed,
      // then the server answers the new sync, which brings the delete.
      expect(await tab.flush()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text");
      expect(tab.acknowledged.get(BOB)).toBe(3);
      expect(h.hints).toEqual([]);
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("a slow uplink under the attack: the wait runs out before the refusal, and nothing is applied", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    const timers = heldTimers();
    try {
      expect(await tab.reconnect()).toBe("ok");
      typeAndDrop(tab, false);
      const { written, deleted } = deletedTextPlant(h.server, BOB, 3);
      expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
      await tab.connect();
      timers.fire(HOLD_TIMEOUT_MS);
      expect(text(bob)).toBe("Hi some text");
      expect(await tab.flush()).toBe("update_overlap");
      expect(text(bob)).toBe("Hi some text");
      timers.restore();
      expect(await tab.recover()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("Hi some text");
      expect(blocks(bob)).toBe(blocks(h.server));
      expect(compareFreshClient(h.server)).toBe("same");
    } finally {
      timers.restore();
      tab.stop();
      h.done();
    }
  });

  it("deletes queued offline: their acknowledgements don't end the hold before the refusal", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { queue: true });
    try {
      expect(await tab.reconnect()).toBe("ok");
      tab.disconnect();
      // Offline: two deletes (delete-only frames), then typing.
      paragraphText(bob).delete(8, 1);
      paragraphText(bob).delete(0, 1);
      paragraphText(bob).insert(0, "Hi ");
      expect(text(bob)).toBe("Hi ome tex");
      const { written, deleted } = deletedTextPlant(h.server, BOB, 3);
      expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
      await tab.connect();
      // The queued deletes are acknowledged; the provider's count reaches 0.
      expect(await tab.flush()).toBe("update_overlap");
      expect(text(bob)).toBe("Hi ome tex");
      expect(await tab.recover()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("Hi ome tex");
      expect(compareFreshClient(h.server)).toBe("same");
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("frames queued offline don't get clocks still in flight acknowledged", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { queue: true });
    try {
      expect(await tab.reconnect()).toBe("ok");
      tab.disconnect();
      paragraphText(bob).insert(9, "a");
      await tab.connect();
      // Sent after the sync's check: "a", the sync step 2, the check, "b".
      paragraphText(bob).insert(10, "b");
      expect(tab.pending()).toBe(4);
      expect(await tab.flush(3)).toBe("ok");
      // The provider's count is 0 ("a"'s acknowledgement was never
      // counted), but "b" is still in flight.
      expect(tab.provider.unsyncedChanges).toBe(0);
      expect(tab.acknowledged.get(BOB)).toBe(1);
      // It's lost with the socket, and someone writes its clock meanwhile.
      tab.disconnect();
      const { written, deleted } = deletedTextPlant(h.server, BOB, 1);
      expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
      expect(await tab.reconnect()).toBe("update_overlap");
      expect(text(bob)).toBe("some textab");
      expect(await tab.recover()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some textab");
      // Counted exactly once echoed: the next frame is acknowledged.
      paragraphText(bob).insert(11, "c");
      expect(await tab.flush()).toBe("ok");
      expect(tab.acknowledged.get(bob.clientID)).toBe(
        Y.getState(bob.store, bob.clientID),
      );
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("an echo of a check it never sent ends nothing", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      await lostAcknowledgement(h, tab);
      await tab.connect();
      tab.provider.onMessage({
        data: hocusStateless(encodeSyncChecked(syncCheckNonce())),
      });
      expect(text(bob)).toBe("Hi some text");
      expect(await tab.flush()).toBe("ok");
      expect(text(bob)).toBe("some text");
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("a check from before a detach and attach is never answered after it", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      await lostAcknowledgement(h, tab);
      const before = tab.acknowledged.get(BOB);
      await tab.connect();
      const [nonce] = tab.checks();
      expect(nonce).toBeString();
      // Its refusal's close is lost while detached; the check is answered
      // on the next connection.
      tab.reattach();
      tab.provider.onMessage({
        data: hocusStateless(encodeSyncChecked(nonce)),
      });
      expect(text(bob)).toBe("Hi some text");
      expect(tab.acknowledged.get(BOB)).toBe(before);
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("an echo after a refusal on a read-only connection acknowledges nothing", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const acknowledged: AcknowledgedClocks = new Map();
    const tab = liveTab(h, bob, acknowledged);
    const viewer = liveTab(h, bob, acknowledged, { readOnly: true });
    try {
      expect(await tab.reconnect()).toBe("ok");
      const before = acknowledged.get(BOB);
      tab.disconnect();
      tab.stop();
      // Demoted to a viewer while offline: the re-send is refused, the
      // check still echoed.
      paragraphText(bob).insert(0, "a");
      expect(await viewer.reconnect()).toBe("ok");
      expect(text(h.server)).toBe("some text");
      expect(acknowledged.get(BOB)).toBe(before);
    } finally {
      viewer.stop();
      h.done();
    }
  });

  it("a close drops what was held; the rejoin's sync step 2 brings it again", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      expect(
        await h.send(captured(bob, () => paragraphText(bob).insert(0, "Hi "))),
      ).toBe("ok");
      tab.disconnect();
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(0, 3))),
      ).toBe("ok");
      await tab.connect();
      tab.disconnect();
      expect(text(bob)).toBe("Hi some text");
      expect(await tab.reconnect()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some text");
    } finally {
      tab.stop();
      h.done();
    }
  });

  for (const order of ["owner first", "other tab first"])
    it(`two tabs restoring one copy: its owner holds and re-issues once, both converge (${order})`, async () => {
      const h = await hub();
      const device = new FakeLocks();
      const store = new LocalDocStore(createMemoryBackend(), "ws.example");
      const live: ReturnType<typeof liveTab>[] = [];
      try {
        await discardedLoad(store, device, h.send, "bc");
        const { written, deleted } = deletedTextPlant(h.server, BOB, 2);
        expect(await h.send(Y.mergeUpdates([written, deleted]))).toBe("ok");
        const [owner, other] = await restoredTabs(store, device, [3101, 3102]);
        expect(owner.acknowledged.has(BOB)).toBe(true);
        expect(other.acknowledged.has(BOB)).toBe(false);
        const tabs = [owner, other].map((tab) =>
          liveTab(h, tab.doc, tab.acknowledged),
        );
        live.push(...tabs);
        const [ownerTab, otherTab] = tabs;
        for (const tab of order === "owner first"
          ? tabs
          : [otherTab, ownerTab]) {
          const result = await tab.reconnect();
          if (tab === otherTab) {
            expect(result).toBe("ok");
            continue;
          }
          expect(result).toBe("update_overlap");
          expect(text(tab.doc)).toBe("some textabc");
          expect(await tab.recover()).toBe("ok");
        }
        expect(h.hints).toEqual([{ client: BOB, clock: 1 }]);
        // The stored id is given up once, by its owner.
        expect(owner.acknowledged.get(BOB)).toBe(GIVEN_UP);
        expect(other.acknowledged.has(BOB)).toBe(false);
        for (const doc of [h.server, h.viewer, owner.doc, other.doc])
          expect(text(doc)).toBe("some textabc");
        expect(blocks(owner.doc)).toBe(blocks(h.server));
        expect(blocks(other.doc)).toBe(blocks(h.server));
        expect(compareFreshClient(h.server)).toBe("same");
      } finally {
        for (const tab of live) tab.stop();
        h.done();
      }
    });

  it("splits a frame's delete set at the held clocks, and the parts apply as the whole", () => {
    const source = clientOf(BOB, fuzzBase());
    const base = Y.encodeStateAsUpdate(source);
    const update = captured(source, () => {
      paragraphText(source).insert(0, "abcdef");
      paragraphText(source).delete(1, 4);
      source.getMap("meta").set("k", 1);
    });
    const split = splitDeletes(update, new Map([[BOB, [2, 4]]]));
    expect(split).not.toBeNull();
    const held = Y.decodeUpdate(split?.held as Uint8Array);
    expect(held.structs).toEqual([]);
    expect([...held.ds.clients]).toEqual([[BOB, [{ clock: 2, len: 2 }]]]);
    const now = Y.decodeUpdate(split?.now as Uint8Array);
    expect(now.ds.clients.get(BOB)).toEqual([
      { clock: 1, len: 1 },
      { clock: 4, len: 1 },
    ]);
    const parts = clientOf(NOBODY, base);
    Y.applyUpdate(parts, split?.now as Uint8Array);
    expect(text(parts)).toBe("acdfsome text");
    Y.applyUpdate(parts, split?.held as Uint8Array);
    const whole = clientOf(NOBODY, base);
    Y.applyUpdate(whole, update);
    expect(text(parts)).toBe(text(whole));
    expect(parts.getMap("meta").get("k")).toBe(1);
    // A delete set that doesn't reach the held clocks: as it is.
    expect(splitDeletes(update, new Map([[BOB, [6, 9]]]))).toBeNull();
    expect(splitDeletes(update, new Map([[NOBODY, [0, 9]]]))).toBeNull();
  });
});

describe("clocks the session never sent (#442)", () => {
  /** Deleted content at Bob's clock 1 with the anchor he'd type at next. */
  const predictedPlant = (length: number) =>
    encodeUpdate([
      {
        client: BOB,
        clock: 1,
        structs: [
          {
            kind: "item",
            ...predictedAnchor(1),
            content: { k: "deleted", len: length },
          },
        ],
      },
    ]);

  for (const queue of [true, false])
    it(`deleted content with Bob's predicted placement at his offline clocks: re-issued at the sync, nothing lost (${queue ? "queued" : "sync step 2"})`, async () => {
      const h = await hub();
      const bob = clientOf(BOB, fuzzBase());
      const tab = liveTab(h, bob, new Map(), { queue });
      try {
        expect(await tab.reconnect()).toBe("ok");
        paragraphText(bob).insert(9, "a");
        expect(await tab.flush()).toBe("ok");
        expect(tab.acknowledged.get(BOB)).toBe(1);
        tab.disconnect();
        // Offline, Bob types on at his caret, where anyone watching his
        // presence would expect him to.
        paragraphText(bob).insert(10, "b");
        paragraphText(bob).insert(11, "c");
        // The server can't tell the plant from his own repeat.
        expect(await h.send(predictedPlant(2))).toBe("ok");
        expect(Y.getState(h.server.store, BOB)).toBe(3);

        // Nothing past clock 1 ever went out: the session re-issues before
        // its sync step 2, with no refusal and no held delete to apply.
        await tab.connect();
        expect(bob.clientID).not.toBe(BOB);
        expect(await tab.flush()).toBe("ok");
        expect(h.hints).toEqual([]);
        expect(h.logged("ws_update_overlap")).toEqual([]);
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("some textabc");
        expect(blocks(bob)).toBe(blocks(h.server));
        expect(compareFreshClient(h.server)).toBe("same");
        expect(tab.acknowledged.get(BOB)).toBe(GIVEN_UP);

        paragraphText(bob).insert(12, "d");
        expect(await tab.flush()).toBe("ok");
        for (const doc of [h.server, h.viewer, bob])
          expect(text(doc)).toBe("some textabcd");
      } finally {
        tab.stop();
        h.done();
      }
    });

  it("a squat past a frame lost in flight moves that frame too", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      paragraphText(bob).insert(9, "a");
      // Sent on the open socket, never handled: lost with it.
      tab.disconnect();
      expect(tab.acknowledged.get(BOB) ?? 0).toBe(0);
      paragraphText(bob).insert(10, "b");
      // The squat starts where the server's copy of Bob ends, under his
      // sent frame (with its placement) and over his offline one.
      const own = bob.store.clients.get(BOB)?.[0] as Y.Item;
      expect(
        await h.send(
          encodeUpdate([
            {
              client: BOB,
              clock: 0,
              structs: [
                {
                  kind: "item",
                  origin: own.origin as Y.ID,
                  ...(own.rightOrigin ? { rightOrigin: own.rightOrigin } : {}),
                  content: { k: "deleted", len: 2 },
                },
              ],
            },
          ]),
        ),
      ).toBe("ok");
      expect(Y.getState(h.server.store, BOB)).toBe(2);

      await tab.connect();
      expect(bob.clientID).not.toBe(BOB);
      expect(await tab.flush()).toBe("ok");
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some textab");
      expect(compareFreshClient(h.server)).toBe("same");
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("frames sent on an earlier connection, and on this one before a re-sync, are never counted as unsent", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob, new Map(), { queue: true });
    try {
      expect(await tab.reconnect()).toBe("ok");
      paragraphText(bob).insert(9, "a");
      // Landed, acknowledgement lost.
      expect(await tab.flush(1)).toBe("ok");
      tab.disconnect();
      paragraphText(bob).insert(10, "b");
      await tab.connect();
      expect(bob.clientID).toBe(BOB);
      // Typed after the open, before the sync is checked.
      paragraphText(bob).insert(11, "c");
      expect(await tab.flush()).toBe("ok");
      // A sync again on the same connection: everything was sent on it.
      tab.provider.forceSync();
      expect(await tab.flush()).toBe("ok");
      expect(bob.clientID).toBe(BOB);
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("some textabc");
      // And a reconnect after it.
      tab.disconnect();
      await tab.connect();
      expect(await tab.flush()).toBe("ok");
      expect(bob.clientID).toBe(BOB);
      expect(h.hints).toEqual([]);
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("a squat Yjs integrated while Bob was idle came from the server: not counted as unsent later", async () => {
    const h = await hub();
    const bob = clientOf(BOB, fuzzBase());
    const tab = liveTab(h, bob);
    try {
      expect(await tab.reconnect()).toBe("ok");
      paragraphText(bob).insert(9, "a");
      expect(await tab.flush()).toBe("ok");
      expect(tab.acknowledged.get(BOB)).toBe(1);
      // Past his own clocks, while he's idle: Yjs moves him to a fresh id.
      const attacker = squatter(BOB, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(
          captured(attacker, () => paragraphText(attacker).insert(10, "ZZ")),
        ),
      ).toBe("ok");
      h.endTurn();
      expect(bob.clientID).not.toBe(BOB);
      expect(Y.getState(bob.store, BOB)).toBe(3);
      tab.disconnect();
      paragraphText(bob).insert(0, "Hi ");
      await tab.connect();
      expect(await tab.flush()).toBe("ok");
      // His old id is left as it is; the squatter's text stays theirs.
      expect(tab.acknowledged.get(BOB)).not.toBe(GIVEN_UP);
      expect(h.hints).toEqual([]);
      for (const doc of [h.server, h.viewer, bob])
        expect(text(doc)).toBe("Hi some textaZZ");
    } finally {
      tab.stop();
      h.done();
    }
  });

  it("an id from the device copy, or a page load's first connection, has no bound", () => {
    const bob = clientOf(BOB, fuzzBase());
    paragraphText(bob).insert(9, "ab");
    const server = new Map([[BOB, 2]]);
    expect(unsentHeld(bob, server, new Map(), new Map())).toEqual([]);
    expect(
      unsentHeld(bob, server, new Map([[BOB, 0]]), new Map([[BOB, 0]])),
    ).toEqual([{ client: BOB, clock: 0 }]);
    // Given up, or someone else's.
    expect(
      unsentHeld(bob, server, new Map([[BOB, GIVEN_UP]]), new Map([[BOB, 0]])),
    ).toEqual([]);
    bob.clientID = NOBODY;
    expect(unsentHeld(bob, server, new Map(), new Map([[BOB, 0]]))).toEqual([]);
    // A squat past everything the session holds takes nothing of its own.
    expect(
      unsentHeld(
        bob,
        new Map([[BOB, 9]]),
        new Map([[BOB, 0]]),
        new Map([[BOB, 2]]),
      ),
    ).toEqual([]);
  });
});

describe("a reload or a discarded tab while offline (#442)", () => {
  /** A page load with a live session and its device copy, as `collab-session` wires them. */
  async function pageLoad(
    h: Hub,
    store: LocalDocStore,
    device: LocksLike,
    doc: Y.Doc,
    { readOnly = false } = {},
  ) {
    const acknowledged: AcknowledgedClocks = new Map();
    const locks = tabLocks(device);
    // `verifyOnSync` first, then the copy: as `acquireCollabSession` does.
    const tab = liveTab(h, doc, acknowledged, { queue: true, readOnly });
    const binding = bindLocalCopy(doc, FUZZ_DOCUMENT, store, {
      clientClocks: deviceClocks(doc, acknowledged, locks),
    });
    await binding.hydrated;
    return {
      tab,
      binding,
      /** The page goes away: nothing more is sent or saved, its locks go. */
      discard() {
        binding.destroy();
        tab.stop();
        locks.release();
      },
    };
  }

  /** Bob's earlier load: "a" online (acknowledged), then "bc" offline, saved. */
  async function earlierLoad(h: Hub, store: LocalDocStore, device: LocksLike) {
    const bob = clientOf(BOB, fuzzBase());
    const load = await pageLoad(h, store, device, bob);
    expect(await load.tab.reconnect()).toBe("ok");
    paragraphText(bob).insert(9, "a");
    expect(await load.tab.flush()).toBe("ok");
    expect(load.tab.acknowledged.get(BOB)).toBe(1);
    load.tab.disconnect();
    paragraphText(bob).insert(10, "bc");
    await load.binding.flush(true);
    return load;
  }

  /** Deleted content at Bob's clock 1, where he typed on. */
  const plantAt1 = () =>
    encodeUpdate([
      {
        client: BOB,
        clock: 1,
        structs: [
          {
            kind: "item",
            ...predictedAnchor(1),
            content: { k: "deleted", len: 2 },
          },
        ],
      },
    ]);

  it("a predicted-placement plant at the earlier load's offline clocks: re-issued at the first sync, nothing lost", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      (await earlierLoad(h, store, device)).discard();
      expect(await h.send(plantAt1())).toBe("ok");

      const doc = new Y.Doc();
      doc.clientID = LATE;
      const resumed = await pageLoad(h, store, device, doc);
      expect(text(doc)).toBe("some textabc");
      expect(resumed.tab.acknowledged.get(BOB)).toBe(1);
      try {
        await resumed.tab.connect();
        expect(await resumed.tab.flush()).toBe("ok");
        expect(resumed.tab.acknowledged.get(BOB)).toBe(GIVEN_UP);
        expect(h.hints).toEqual([]);
        for (const each of [h.server, h.viewer, doc])
          expect(text(each)).toBe("some textabc");
        expect(compareFreshClient(h.server)).toBe("same");
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  it("frames the earlier load flushed on a reconnect before it was discarded count as sent: a peer's delete still applies", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      const earlier = await earlierLoad(h, store, device);
      // It reconnects: the queued "bc" goes out and lands, and the page is
      // discarded before any acknowledgement or another save.
      await earlier.tab.connect();
      expect(await earlier.tab.flush(2)).toBe("ok");
      expect(text(h.server)).toBe("some textabc");
      earlier.discard();
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(10, 2))),
      ).toBe("ok");

      const doc = new Y.Doc();
      doc.clientID = LATE;
      const resumed = await pageLoad(h, store, device, doc);
      expect(text(doc)).toBe("some textabc");
      try {
        await resumed.tab.connect();
        expect(await resumed.tab.flush()).toBe("ok");
        // Not re-issued: the re-send passes and the held delete applies.
        expect(resumed.tab.acknowledged.get(BOB)).not.toBe(GIVEN_UP);
        for (const each of [h.server, h.viewer, doc])
          expect(text(each)).toBe("some texta");
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  it("a frame sent live and saved in the copy counts as sent: a peer's delete of it still applies", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      const bob = clientOf(BOB, fuzzBase());
      const earlier = await pageLoad(h, store, device, bob);
      expect(await earlier.tab.reconnect()).toBe("ok");
      // Lands; the acknowledgement is lost with the socket.
      expect(
        await h.send(captured(bob, () => paragraphText(bob).insert(9, "x"))),
      ).toBe("ok");
      earlier.tab.disconnect();
      await earlier.binding.flush(true);
      earlier.discard();
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(9, 1))),
      ).toBe("ok");

      const doc = new Y.Doc();
      doc.clientID = LATE;
      const resumed = await pageLoad(h, store, device, doc);
      try {
        await resumed.tab.connect();
        expect(await resumed.tab.flush()).toBe("ok");
        expect(resumed.tab.acknowledged.get(BOB)).not.toBe(GIVEN_UP);
        for (const each of [h.server, h.viewer, doc])
          expect(text(each)).toBe("some text");
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  it("a page load that re-sent an earlier load's offline text and was discarded right after its connect: the text counts as sent", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      (await earlierLoad(h, store, device)).discard();
      // The next load takes Bob's id in and re-sends "bc" in its sync
      // step 2; its socket flushed (`connect`) before that, and the page
      // is discarded with no transaction or save after it.
      const second = new Y.Doc();
      second.clientID = LATE;
      const relay = await pageLoad(h, store, device, second);
      await relay.tab.connect();
      expect(await relay.tab.flush(1)).toBe("ok");
      expect(text(h.server)).toBe("some textabc");
      relay.discard();
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(10, 2))),
      ).toBe("ok");

      const doc = new Y.Doc();
      doc.clientID = LATE + 1;
      const resumed = await pageLoad(h, store, device, doc);
      try {
        await resumed.tab.connect();
        expect(await resumed.tab.flush()).toBe("ok");
        // Not re-issued: the peer's delete applies.
        expect(resumed.tab.acknowledged.get(BOB)).not.toBe(GIVEN_UP);
        for (const each of [h.server, h.viewer, doc])
          expect(text(each)).toBe("some texta");
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  /**
   * Bob's tab is offline with "bc" saved in the copy (it holds his id's
   * lock); a second tab opens the document from the copy, which relays his
   * offline text in its sync step 2. `plant`: deleted content at his
   * offline clocks "before" the second tab connects, or "racing" its sync
   * step 2 (after the server's sync step 1 reached it). `peerDeletes`: a
   * peer deletes "bc" once it landed. Then Bob's tab reconnects.
   */
  async function relayed(
    plant: "before" | "racing" | "after" | null,
    peerDeletes = false,
    readOnly = false,
  ) {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    const owner = await earlierLoad(h, store, device);
    if (plant === "before") expect(await h.send(plantAt1())).toBe("ok");
    const second = new Y.Doc();
    second.clientID = LATE;
    const relay = await pageLoad(h, store, device, second, { readOnly });
    await relay.tab.connect();
    if (plant === "racing") expect(await h.send(plantAt1())).toBe("ok");
    expect(await relay.tab.flush()).toBe("ok");
    expect(text(h.server)).toBe(
      plant || readOnly ? "some texta" : "some textabc",
    );
    if (plant === "after") expect(await h.send(plantAt1())).toBe("ok");
    if (peerDeletes) {
      const peer = clientOf(NOBODY, Y.encodeStateAsUpdate(h.server));
      expect(
        await h.send(captured(peer, () => paragraphText(peer).delete(10, 2))),
      ).toBe("ok");
    }
    await owner.tab.connect();
    expect(await owner.tab.flush()).toBe("ok");
    const docs = [h.server, h.viewer, owner.tab.doc, second];
    return {
      h,
      owner,
      docs,
      done() {
        relay.discard();
        owner.discard();
        forgetSentClocks();
        h.done();
      },
    };
  }

  it("a second tab that relays the owner's offline text over a plant made before it connected never records it: the owner re-issues", async () => {
    const run = await relayed("before");
    try {
      expect(run.owner.tab.acknowledged.get(BOB)).toBe(GIVEN_UP);
      for (const each of run.docs) expect(text(each)).toBe("some textabc");
    } finally {
      run.done();
    }
  });

  it("a plant racing the relay's sync step 2 reaches the relaying tab before the echo: it records nothing, and the owner re-issues", async () => {
    const run = await relayed("racing");
    try {
      expect(run.owner.tab.acknowledged.get(BOB)).toBe(GIVEN_UP);
      for (const each of run.docs) expect(text(each)).toBe("some textabc");
    } finally {
      run.done();
    }
  });

  it("a relay the server refused (a read-only connection) is never recorded, though its check is echoed: a later plant is re-issued", async () => {
    const run = await relayed("after", false, true);
    try {
      expect(run.owner.tab.acknowledged.get(BOB)).toBe(GIVEN_UP);
      for (const each of run.docs) expect(text(each)).toBe("some textabc");
    } finally {
      run.done();
    }
  });

  it("an honest relay is recorded once echoed: the owner's reconnect re-issues nothing, and a peer's delete of it stays", async () => {
    const run = await relayed(null, true);
    try {
      expect(run.owner.tab.acknowledged.get(BOB)).not.toBe(GIVEN_UP);
      for (const each of run.docs) expect(text(each)).toBe("some texta");
    } finally {
      run.done();
    }
  });

  it("a session whose writer lock isn't granted writes no record, so a fold can't race it", async () => {
    const h = await hub();
    const device = new FakeLocks();
    // Every lock as usual but the writers': theirs never come.
    const pending: LocksLike = {
      request: ((name: string, ...rest: unknown[]) =>
        name.startsWith("tinydocy-sent/")
          ? new Promise<never>(() => {})
          : (device.request as (...args: unknown[]) => Promise<never>)(
              name,
              ...rest,
            )) as LocksLike["request"],
    };
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    const bob = clientOf(BOB, fuzzBase());
    const load = await pageLoad(h, store, pending, bob);
    try {
      expect(await load.tab.reconnect()).toBe("ok");
      paragraphText(bob).insert(9, "a");
      expect(await load.tab.flush()).toBe("ok");
      await load.binding.flush(true);
      expect(sentClockWriters(FUZZ_DOCUMENT).size).toBe(0);
    } finally {
      load.discard();
      forgetSentClocks();
      h.done();
    }
  });

  it("a load that never connected records its id at 0: a plant at its offline clocks is re-issued", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      // Opened offline from an earlier copy: "ab" typed, saved, discarded.
      const bob = clientOf(BOB, fuzzBase());
      const earlier = await pageLoad(h, store, device, bob);
      const first = Y.decodeUpdate(
        captured(bob, () => paragraphText(bob).insert(9, "ab")),
      ).structs[0] as Y.Item;
      await earlier.binding.flush(true);
      earlier.discard();
      expect(readSentClock(FUZZ_DOCUMENT, BOB)).toBe(0);
      const at = (id: Y.ID | null) =>
        id ? { client: id.client, clock: id.clock } : undefined;
      expect(
        await h.send(
          encodeUpdate([
            {
              client: BOB,
              clock: 0,
              structs: [
                {
                  kind: "item",
                  origin: at(first.origin),
                  rightOrigin: at(first.rightOrigin),
                  content: { k: "deleted", len: 2 },
                },
              ],
            },
          ]),
        ),
      ).toBe("ok");

      const doc = new Y.Doc();
      doc.clientID = LATE;
      const resumed = await pageLoad(h, store, device, doc);
      try {
        await resumed.tab.connect();
        expect(await resumed.tab.flush()).toBe("ok");
        expect(resumed.tab.acknowledged.get(BOB)).toBe(GIVEN_UP);
        for (const each of [h.server, h.viewer, doc])
          expect(text(each)).toBe("some textab");
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  it("a page load folds the keys of sessions that are gone into its own, and keeps live ones'", async () => {
    const h = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      (await earlierLoad(h, store, device)).discard();
      // Sessions that are gone wrote under Bob's id, one live session too.
      for (const writer of [1, 2, 3]) {
        writeSentClock(FUZZ_DOCUMENT, BOB, writer, writer);
        writeSentClock(FUZZ_DOCUMENT, NOBODY, writer, 1);
      }
      const live = 4;
      writeSentClock(FUZZ_DOCUMENT, BOB, live, 0);
      void device.request(
        `tinydocy-sent/${FUZZ_DOCUMENT}/${live}`,
        () => new Promise(() => {}),
      );
      const before = sentClockWriters(FUZZ_DOCUMENT).size;
      expect(before).toBe(5);

      const doc = new Y.Doc();
      doc.clientID = LATE;
      const resumed = await pageLoad(h, store, device, doc);
      try {
        for (let tries = 0; tries < 100; tries++) {
          if (sentClockWriters(FUZZ_DOCUMENT).size <= 2) break;
          await Bun.sleep(1);
        }
        // The live writer's, and this load's (which took the rest in).
        expect(sentClockWriters(FUZZ_DOCUMENT).size).toBe(2);
        expect(readSentClock(FUZZ_DOCUMENT, BOB)).toBe(3);
        // Ids the copy doesn't name went with the earlier records.
        expect(readSentClock(FUZZ_DOCUMENT, NOBODY)).toBeNull();
      } finally {
        resumed.discard();
      }
    } finally {
      forgetSentClocks();
      h.done();
    }
  });

  it("an id's record is the highest of its writers', and goes whole with the copy or its age", () => {
    const day = 24 * 60 * 60 * 1000;
    try {
      writeSentClock("doc", 1, 10, 5, 1_000);
      writeSentClock("doc", 1, 11, 3, 2_000);
      expect(readSentClock("doc", 1, 2_000)).toBe(5);
      writeSentClock("other/name", 2, 10, 7, 2_000);
      expect(readSentClock("other/name", 2, 2_000)).toBe(7);
      expect([...sentClockWriters("doc")].sort()).toEqual([10, 11]);
      // The id expires only once its newest key is older than the copies:
      // the older writer's higher value never drops out alone.
      expect(readSentClock("doc", 1, 1_000 + 14 * day)).toBe(5);
      expect(readSentClock("doc", 1, 2_000 + 14 * day)).toBeNull();
      forgetSentClocks(() => true, 1_000 + 14 * day);
      expect(readSentClock("doc", 1, 2_000)).toBe(5);
      // A writer that is gone folds into a live one, highest value kept.
      expect([...absorbSentClocks("doc", 10, 11, 3_000)]).toEqual([[1, 5]]);
      expect([...sentClockWriters("doc")]).toEqual([11]);
      expect(readSentClock("doc", 1, 3_000)).toBe(5);
      forgetSentClocks((name) => name !== "doc", 3_000);
      expect(readSentClock("doc", 1, 3_000)).toBeNull();
      expect(readSentClock("other/name", 2, 3_000)).toBe(7);
      // A malformed record reads as none, and goes.
      localStorage.setItem("tinydocy-sent/3/12/doc", "x");
      expect(readSentClock("doc", 3)).toBeNull();
      forgetSentClocks(() => true);
      expect(localStorage.getItem("tinydocy-sent/3/12/doc")).toBeNull();
    } finally {
      forgetSentClocks();
    }
  });

  it("a write that fails takes the id's whole record, never leaving a lower writer's", () => {
    const at = 1_000;
    let restore = () => {};
    try {
      writeSentClock("doc", 1, 10, 3, at);
      writeSentClock("doc", 1, 11, 5, at);
      // Full until the failed id's keys go: then its tombstone fits.
      restore = interceptStorageWrites((real, key, value) => {
        if (key !== "tinydocy-sent/1/0/doc")
          throw new DOMException("full", "QuotaExceededError");
        real.setItem(key, value);
      });
      writeSentClock("doc", 1, 11, 9, at);
      restore();
      expect(readSentClock("doc", 1, at)).toBeNull();
      // The lower writer can't bring its value back: the id stays dropped
      // for as long as a copy could name it.
      writeSentClock("doc", 1, 10, 4, at);
      expect(localStorage.getItem("tinydocy-sent/1/10/doc")).toBeNull();
      // Nor does a write that raced the tombstone count.
      localStorage.setItem("tinydocy-sent/1/12/doc", `4:${at}`);
      expect(readSentClock("doc", 1, at)).toBeNull();
      localStorage.removeItem("tinydocy-sent/1/12/doc");
      const late = at + 14 * 24 * 60 * 60 * 1000;
      writeSentClock("doc", 1, 10, 4, late);
      expect(readSentClock("doc", 1, late)).toBe(4);
    } finally {
      restore();
      forgetSentClocks();
    }
  });
});

describe("a collected hint at an id the session never wrote (#428)", () => {
  const FORGED = 5555;
  /** A tab holding a forged map entry an old device copy kept. */
  function withForgedEntry(): Y.Doc {
    const doc = clientOf(3101, fuzzBase());
    const forger = clientOf(FORGED, fuzzBase());
    forger.getMap("meta").set("level", 5);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(forger));
    return doc;
  }

  it("is not re-issued, whatever its lock says", async () => {
    const tab = withForgedEntry();
    const acknowledged: AcknowledgedClocks = new Map();
    deviceClocks(tab, acknowledged, tabLocks(new FakeLocks()));
    const awareness = new Awareness(tab);
    const hint: OverlapHint = { client: FORGED, clock: 0, kind: "gc" };
    // Its lock is free and no session shows it: claimed...
    expect(await claimClientId(tab, acknowledged, FORGED, awareness)).toBe(
      true,
    );
    // ...but this session never wrote under it, nor did its copy.
    expect(reissueClocks(tab, hint, { awareness, acknowledged })).toBeNull();
    expect(tab.clientID).toBe(3101);
    expect(tab.store.clients.has(FORGED)).toBe(true);
    awareness.destroy();
  });

  it("an id the device copy stored is still re-issued, with or without its lock", async () => {
    for (const device of [new FakeLocks(), null]) {
      const store = new LocalDocStore(createMemoryBackend(), "ws.example");
      const { send, done } = await hub();
      try {
        await discardedLoad(store, device, send, "bc");
      } finally {
        done();
      }
      const [tab] = await restoredTabs(store, device, [LATE]);
      const awareness = new Awareness(tab.doc);
      await claimClientId(tab.doc, tab.acknowledged, BOB, awareness);
      expect(
        reissueClocks(
          tab.doc,
          { client: BOB, clock: 1, kind: "gc" },
          { awareness, acknowledged: tab.acknowledged },
        ),
      ).not.toBeNull();
      expect(text(tab.doc)).toBe("some textabc");
      awareness.destroy();
    }
  });

  it("trade-off: a gc plant at an id from a copy saved before #422 is left alone", async () => {
    const { send, reconnect, hints, done } = await hub();
    const device = new FakeLocks();
    const store = new LocalDocStore(createMemoryBackend(), "ws.example");
    try {
      await discardedLoad(store, device, send, "Hi ", true);
      expect(await send(gcPlant(BOB, 1, 1))).toBe("ok");
      const [resumed] = await restoredTabs(store, device, [LATE]);
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
        "update_overlap",
      );
      expect(hints).toEqual([{ client: BOB, clock: 1, kind: "gc" }]);
      // The copy stored no ids: Bob's earlier id looks like a forged one.
      const awareness = new Awareness(resumed.doc);
      expect(
        await claimClientId(resumed.doc, resumed.acknowledged, BOB, awareness),
      ).toBe(true);
      expect(
        reissueClocks(resumed.doc, hints[0], {
          awareness,
          acknowledged: resumed.acknowledged,
        }),
      ).toBeNull();
      expect(await reconnect(resumed.doc, resumed.acknowledged)).toBe(
        "update_overlap",
      );
      awareness.destroy();
    } finally {
      done();
    }
  });

  it("a placement hint there is re-issued as before", async () => {
    const tab = withForgedEntry();
    const acknowledged: AcknowledgedClocks = new Map();
    deviceClocks(tab, acknowledged, tabLocks(null));
    const awareness = new Awareness(tab);
    await claimClientId(tab, acknowledged, FORGED, awareness);
    expect(
      reissueClocks(
        tab,
        { client: FORGED, clock: 0 },
        { awareness, acknowledged },
      ),
    ).not.toBeNull();
    awareness.destroy();
  });

  it("the server's gc hint says so; its others don't", () => {
    for (const hint of [
      { client: 1, clock: 2, kind: "gc" as const },
      { client: 1, clock: 2 },
    ])
      expect(parseOverlapHint(encodeOverlapHint(hint))).toEqual(hint);
    expect(
      parseOverlapHint(
        JSON.stringify({
          type: "tinydocy:update_overlap",
          client: 1,
          clock: 2,
          kind: "placement",
        }),
      ),
    ).toEqual({ client: 1, clock: 2 });
  });
});

describe("sync checks (#428)", () => {
  /** The guard alone, with its clock and its log lines. */
  function checker() {
    let now = 0;
    const events: Record<string, unknown>[] = [];
    const warn = spyOn(console, "warn").mockImplementation((line: unknown) => {
      events.push(JSON.parse(String(line)));
    });
    const guard = new DocumentGuard({
      maxDocumentBytes: () => 1e9,
      maxAwarenessStateBytes: 4096,
      now: () => now,
    });
    /** What the server sent, in order: echoes, and its broadcasts' flushes. */
    const sent: string[] = [];
    const server = Object.assign(new Y.Doc(), {
      flush: () => sent.push("flush"),
    });
    /** A connection, and the stateless payloads the server sends it. */
    const connect = () => {
      const got: string[] = [];
      return {
        got,
        request: { headers: new Headers() },
        sendStateless: (payload: string) => {
          sent.push(payload);
          got.push(payload);
        },
      };
    };
    const frame = (
      bytes: Uint8Array,
      connection: ReturnType<typeof connect>,
    ): Promise<void> =>
      guard.beforeHandleMessage({
        documentName: FUZZ_DOCUMENT,
        update: bytes,
        requestHeaders: new Headers(),
        document: server,
        connection,
      } as never);
    return {
      sent,
      connect,
      check: (payload: string, connection: ReturnType<typeof connect>) =>
        frame(hocusStateless(payload), connection),
      frame,
      refused: () =>
        events.filter((event) => event.event === "ws_sync_check_refused"),
      tick: (ms: number) => {
        now += ms;
      },
      done: () => warn.mockRestore(),
    };
  }

  it("flushes the document's pending broadcasts before each echo, never for a check it refuses (#442)", async () => {
    const c = checker();
    try {
      const sender = c.connect();
      const nonce = syncCheckNonce();
      await c.check(encodeSyncCheck(nonce), sender);
      expect(c.sent).toEqual(["flush", encodeSyncChecked(nonce)]);
      await c.check("tinydocy:sync_check:!", sender);
      expect(c.sent).toHaveLength(2);
    } finally {
      c.done();
    }
  });

  it("echoes a check to the connection that sent it, and to no other", async () => {
    const c = checker();
    try {
      const [sender, other] = [c.connect(), c.connect()];
      const nonce = syncCheckNonce();
      await c.check(encodeSyncCheck(nonce), sender);
      expect(sender.got).toEqual([encodeSyncChecked(nonce)]);
      expect(other.got).toEqual([]);
      // Other stateless payloads, an echo sent back, and sync frames: left
      // to Hocus, unanswered.
      await c.check("hello", sender);
      await c.check(encodeSyncChecked(nonce), sender);
      await c.frame(hocusSync(2, Y.encodeStateAsUpdate(new Y.Doc())), sender);
      expect(sender.got).toHaveLength(1);
      expect(c.refused()).toEqual([]);
    } finally {
      c.done();
    }
  });

  it("leaves malformed checks unanswered, logged once per window", async () => {
    const c = checker();
    try {
      const sender = c.connect();
      for (const nonce of ["short", "x".repeat(65), "not a nonce at all!!"])
        await c.check(encodeSyncCheck(nonce), sender);
      // Too long to be one: never decoded, not even logged.
      await c.check(
        encodeSyncCheck("x".repeat(SYNC_CHECK_MAX_PAYLOAD)),
        sender,
      );
      expect(sender.got).toEqual([]);
      expect(c.refused()).toMatchObject([
        { documentName: FUZZ_DOCUMENT, why: "malformed", held: 0 },
      ]);
    } finally {
      c.done();
    }
  });

  it(`answers at most ${SYNC_CHECKS_PER_MINUTE} a minute per connection`, async () => {
    const c = checker();
    try {
      const [busy, calm] = [c.connect(), c.connect()];
      for (let i = 0; i <= SYNC_CHECKS_PER_MINUTE; i++)
        await c.check(encodeSyncCheck(syncCheckNonce()), busy);
      expect(busy.got).toHaveLength(SYNC_CHECKS_PER_MINUTE);
      expect(c.refused()).toMatchObject([{ why: "rate" }]);
      // Another connection has its own allowance.
      await c.check(encodeSyncCheck(syncCheckNonce()), calm);
      expect(calm.got).toHaveLength(1);
      c.tick(60_000);
      await c.check(encodeSyncCheck(syncCheckNonce()), busy);
      expect(busy.got).toHaveLength(SYNC_CHECKS_PER_MINUTE + 1);
    } finally {
      c.done();
    }
  });
});

describe("verifyOnSync on one provider twice", () => {
  /** A provider with its own `onMessage`, counting the checks sent. */
  function stackable(doc: Y.Doc) {
    const handled: unknown[] = [];
    const provider = {
      isAttached: true,
      isSynced: true,
      effectiveName: FUZZ_DOCUMENT,
      awareness: null,
      unsyncedChanges: 0,
      checks: 0,
      on() {},
      off() {},
      send() {},
      incrementUnsyncedChanges() {},
      sendStateless() {
        provider.checks += 1;
      },
      onMessage(event: unknown) {
        handled.push(event);
      },
    };
    const original = provider.onMessage;
    /** A sync step 1 from the server: each active wrapper sends a check. */
    const step1 = async () => {
      provider.onMessage({ data: hocusSync(0, Y.encodeStateVector(doc)) });
      await Promise.resolve();
    };
    return { provider, original, handled, step1 };
  }

  for (const order of ["first stopped first", "last stopped first"])
    it(`stops in any order (${order})`, async () => {
      const doc = new Y.Doc();
      const { provider, original, handled, step1 } = stackable(doc);
      const first = verifyOnSync(provider as never, doc, new Map());
      const second = verifyOnSync(provider as never, doc, new Map());
      await step1();
      expect(provider.checks).toBe(2);
      const [early, late] =
        order === "first stopped first" ? [first, second] : [second, first];
      early();
      // The other one still sees every frame.
      await step1();
      expect(provider.checks).toBe(3);
      late();
      await step1();
      expect(provider.checks).toBe(3);
      // Every frame reached the provider's own handling.
      expect(handled).toHaveLength(3);
      if (order === "last stopped first")
        expect(provider.onMessage).toBe(original);
    });
});
