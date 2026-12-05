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

import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  DocumentGuard,
  inspectUpdate,
} from "@/lib/security/hocus-document-guard";
import { trimPendingDeletes } from "@/lib/security/pending-deletes";
import { encodeStateWithoutPending } from "@/lib/security/sync-step2-pending";
import {
  encodeOverlapHint,
  followClientId,
  type OverlapHint,
  parseOverlapHint,
} from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import {
  type AcknowledgedClocks,
  acknowledge,
  squattedClock,
  unverifiedUpdate,
  verifyOnSync,
} from "@/lib/sync/overlap-verify";
import {
  captured,
  clientOf,
  compareFreshClient,
  FUZZ_DOCUMENT,
  fuzzBase,
  paragraphText,
  syncFrame,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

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
  const hints: OverlapHint[] = [];
  /** A connection of its own; `send` makes a fresh one unless given one. */
  const connect = () => ({
    request: { headers: new Headers() },
    sendStateless: (payload: string) => {
      const hint = parseOverlapHint(payload);
      if (hint) hints.push(hint);
    },
  });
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
    connect,
    sync,
    reconnect,
    hints,
    logged,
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

  it("an earlier session's id from the device copy is re-issued too", async () => {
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
      expect(await reconnect(resumed, acknowledged)).toBe("update_overlap");
      expect(hints).toEqual([{ client: BOB, clock: 0 }]);
      expect(
        reissueClocks(resumed, hints[0], {
          awareness: new Awareness(resumed),
          acknowledged,
        }),
      ).not.toBeNull();
      // Not its own id: it keeps writing under the one it has.
      expect(resumed.clientID).toBe(LATE);
      expect(await reconnect(resumed, acknowledged)).toBe("ok");
      for (const doc of [server, viewer, resumed])
        expect(text(doc)).toBe("Hi some text");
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

  it("is not re-issued for an id another live session shows", () => {
    const tab = clientOf(LATE, fuzzBase());
    const other = clientOf(BOB, fuzzBase());
    paragraphText(other).insert(0, "Hi ");
    Y.applyUpdate(tab, Y.encodeStateAsUpdate(other));
    const awareness = new Awareness(tab);
    // The other tab's presence, as the server relays it.
    const otherPresence = new Awareness(other);
    otherPresence.setLocalState({ user: { name: "Bob" } });
    awareness.getStates().set(BOB, { user: { name: "Bob" } });
    expect(
      reissueClocks(tab, { client: BOB, clock: 0 }, { awareness }),
    ).toBeNull();
    expect(text(tab)).toBe("Hi some text");
    otherPresence.destroy();
    awareness.destroy();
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
        expect(hints).toEqual([{ client: BOB, clock: 0 }]);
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
      expect(hints).toEqual([{ client: BOB, clock: 1 }]);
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
        expect(hints).toEqual([{ client: BOB, clock: 0 }]);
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
        expect(hints).toEqual([{ client: BOB, clock: 0 }]);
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
      expect(hints).toEqual([{ client: BOB, clock: hello - 1 }]);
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
      expect(hints).toEqual([{ client: BOB, clock: 0 }]);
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
