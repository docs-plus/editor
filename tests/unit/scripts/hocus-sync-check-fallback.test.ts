/**
 * #464 against a real Hocus, with Bob's sandbox session (`collab-session`):
 * on a Hocus older than #434, which reads sync checks and never echoes
 * them, the session falls back as soon as a later frame's acknowledgement
 * overtakes the check, instead of after four waits for an echo (10, 20, 40
 * and 80 s). A current Hocus, however slow its echo, never looks like one.
 *
 * Serial (`scripts/unit-tests.ts`): it times how soon Bob catches up.
 */
import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { withClientVersion } from "@/lib/schema-version";
import { verifyOnSync } from "@/lib/sync/overlap-verify";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";
import { dropEchoes, dropIncoming } from "@/tests/helpers/socket-taps";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";
import { budget } from "@/tests/helpers/time-budget";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusModule = typeof import("@/lib/hocuspocus");
type Provider = InstanceType<ProviderModule["HocuspocusProvider"]>;

const TIMEOUT_MS = 60_000;
const WAIT_MS = 20_000;
/** How soon Bob catches up after the reconnect; minutes before #464. */
const CAUGHT_UP_MS = budget(2_000);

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
const { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } =
  realProvider;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

let hocus: SpawnedHocus | null = null;
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await hocus?.stop();
  hocus = null;
  delete window.__HOCUS_URL;
  resetModules();
});

afterAll(() => {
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

/** A peer's provider, on its own socket. */
async function client(name: string): Promise<Provider> {
  const provider = new HocuspocusProvider({
    url: withClientVersion((hocus as SpawnedHocus).url),
    name,
    document: new Y.Doc(),
  });
  cleanups.push(() => provider.destroy());
  await waitFor(() => provider.isSynced, `${name} synced`);
  return provider;
}

/** Sync steps 1 the provider sends from now on: a fallback re-syncs. */
function countSyncs(provider: Provider) {
  const sent = { syncs: 0 };
  const onOutgoing = ({ message }: { message: { encoder: never } }) => {
    try {
      const decoder = decoding.createDecoder(
        encoding.toUint8Array(message.encoder),
      );
      decoding.readVarString(decoder);
      if (decoding.readVarUint(decoder) !== 0) return;
      if (decoding.readVarUint(decoder) === 0) sent.syncs += 1;
    } catch {
      // A reply: its own encoder is empty.
    }
  };
  provider.on("outgoingMessage", onOutgoing);
  cleanups.push(() => provider.off("outgoingMessage", onOutgoing));
  return sent;
}

/**
 * Bob's session with "some text"; then his "Hi " lands but its
 * acknowledgement is lost with the socket, and a peer deletes it while
 * he's away. His reconnect re-sends it, and holds the peer's delete until
 * the re-send's check is answered (#428): the honest case.
 */
async function lostAcknowledgement(tap: "none" | "old Hocus") {
  hocus = await spawnHocus();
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
  if (tap === "old Hocus") cleanups.push(dropEchoes(socket as never));
  const peer = await client(name);
  const restore = dropIncoming(socket as never);
  paragraphText(bob).insert(0, "Hi ");
  await waitFor(() => text(peer.document) === "Hi some text", "landed");
  socket.disconnect();
  await waitFor(
    () => socket.status === WebSocketStatus.Disconnected,
    "Bob offline",
  );
  restore();
  paragraphText(peer.document).delete(0, 3);
  await waitFor(() => !peer.hasUnsyncedChanges, "delete acked");
  return { session, socket, bob, peer };
}

/**
 * Holds what `socket` receives after the first sync step 1 until the
 * returned release, which then delivers it in order.
 */
function holdAfterStep1(socket: {
  emit: (event: string, ...args: unknown[]) => unknown;
}) {
  const emit = socket.emit.bind(socket);
  const held: unknown[][] = [];
  let holding = false;
  const isStep1 = (data: unknown) => {
    try {
      const decoder = decoding.createDecoder(
        new Uint8Array(data as ArrayBuffer),
      );
      decoding.readVarString(decoder);
      return (
        decoding.readVarUint(decoder) === 0 &&
        decoding.readVarUint(decoder) === 0
      );
    } catch {
      return false;
    }
  };
  socket.emit = (event: string, ...args: unknown[]) => {
    if (event !== "message") return emit(event, ...args);
    if (holding) return held.push(args);
    holding = isStep1((args[0] as MessageEvent).data);
    return emit(event, ...args);
  };
  const release = () => {
    socket.emit = emit;
    for (const args of held.splice(0)) emit("message", ...args);
  };
  return Object.assign(release, { holding: () => holding });
}

describe("a Hocus that never echoes sync checks, told at once (#464)", () => {
  it(
    "older than #434: Bob's session falls back as the empty update's acknowledgement arrives, and catches up within seconds",
    async () => {
      const { session, socket, bob, peer } =
        await lostAcknowledgement("old Hocus");
      const sent = countSyncs(session.provider);
      const start = performance.now();
      void socket.connect();
      await waitFor(
        () => text(bob) === "some text" || session.rejectedReason !== null,
        "Bob caught up",
      );
      const elapsed = performance.now() - start;
      expect(session.rejectedReason).toBeNull();
      expect(elapsed).toBeLessThan(CAUGHT_UP_MS);
      // The provider's own sync, then the fallback's.
      expect(sent.syncs).toBe(2);
      // Still syncing, acknowledged by the provider's count.
      paragraphText(bob).insert(9, "!");
      await waitFor(() => text(peer.document) === "some text!", "Bob's !");
      await waitFor(() => !session.provider.hasUnsyncedChanges, "acked");
      expect(session.rejectedReason).toBeNull();
      expect(sent.syncs).toBe(2);
    },
    TIMEOUT_MS,
  );

  it(
    "a current Hocus whose echo is slow: the echo still comes first, so Bob's session never falls back",
    async () => {
      const { session, socket, bob, peer } = await lostAcknowledgement("none");
      const sent = countSyncs(session.provider);
      // Everything after the server's sync step 1 arrives a second late, in
      // order: the re-send's check is answered late, and Bob types on.
      const release = holdAfterStep1(socket as never);
      cleanups.push(release);
      void socket.connect();
      await waitFor(() => release.holding(), "the server's sync step 1");
      paragraphText(bob).insert(12, "!");
      await Bun.sleep(1_000);
      expect(text(bob)).toBe("Hi some text!");
      release();
      await waitFor(
        () =>
          text(bob) === "some text!" && !session.provider.hasUnsyncedChanges,
        "Bob caught up",
      );
      await waitFor(() => text(peer.document) === "some text!", "Bob's !");
      // Long enough for a fallback's sync to go out.
      await Bun.sleep(300);
      expect(sent.syncs).toBe(1);
      expect(session.rejectedReason).toBeNull();
    },
    TIMEOUT_MS,
  );
});

/** Holds what `socket` receives until the release, then delivers each frame in its own task. */
function holdIncoming(socket: {
  emit: (event: string, ...args: unknown[]) => unknown;
}) {
  const emit = socket.emit.bind(socket);
  const held: unknown[][] = [];
  socket.emit = (event: string, ...args: unknown[]) =>
    event === "message" ? held.push(args) : emit(event, ...args);
  return async () => {
    socket.emit = emit;
    for (const args of held.splice(0)) {
      emit("message", ...args);
      await Bun.sleep(0);
    }
  };
}

const paragraphOf = (doc: Y.Doc, value: string) => {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(value)]);
  doc.getXmlFragment("default").insert(0, [paragraph]);
};

/** When session B sets up `verifyOnSync`: at its attach, or before the socket opened. */
const SETUPS = [
  { label: "set up as it attaches", early: false },
  // The #494 re-check: set up while the socket connects, as `collab-session`
  // does while the device copy hydrates, and attached after it opened.
  { label: "set up before the socket opened", early: true },
];

describe("a document reopened on the shared socket (#494 review)", () => {
  for (const { label, early } of SETUPS)
    for (const staleAck of [false, true])
      it(
        `${label}, ${staleAck ? "an acknowledgement still owed to the previous session" : "nothing owed to the previous session"}: a current Hocus is never taken for one that ignores checks`,
        async () => {
          hocus = await spawnHocus();
          const socket = new HocuspocusProviderWebsocket({
            url: withClientVersion(hocus.url),
          });
          cleanups.push(() => socket.destroy());
          const name = crypto.randomUUID();
          const docB = new Y.Doc();
          let b: Provider | null = null;
          const setUp = () => {
            b = new HocuspocusProvider({
              websocketProvider: socket,
              name,
              document: docB,
            });
            const own = b;
            const stop = verifyOnSync(own, docB, new Map());
            cleanups.push(() => {
              stop();
              own.destroy();
            });
            return own;
          };
          if (early) setUp();
          // Session A: synced, then an edit whose acknowledgement is still
          // on its way when A is released (its provider's count can read 0
          // early).
          const docA = new Y.Doc();
          const a = new HocuspocusProvider({
            websocketProvider: socket,
            name,
            document: docA,
          });
          a.attach();
          await waitFor(() => a.isSynced && !a.hasUnsyncedChanges, "A synced");
          await Bun.sleep(200);
          const release = holdIncoming(socket as never);
          if (staleAck) paragraphOf(docA, "from A");
          a.destroy();
          // The server handles A's edit (its acknowledgement is held on the
          // way back) and A's close, so B's frames reach a new connection.
          await Bun.sleep(300);
          // Session B for the same document joins the open socket.
          const session = b ?? setUp();
          const sent = countSyncs(session);
          session.attach();
          // Its auth and sync step 1 go out; then the person types.
          await Bun.sleep(50);
          paragraphOf(docB, "from B");
          await Bun.sleep(300);
          // The downlink catches up, frame by frame, in order.
          await release();
          await waitFor(
            () => session.isSynced && !session.hasUnsyncedChanges,
            "B synced",
          );
          // Long enough for a fallback's sync to go out.
          await Bun.sleep(300);
          expect(sent.syncs).toBe(1);
        },
        TIMEOUT_MS,
      );
});
