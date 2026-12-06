/**
 * Sync checks against a real Hocus (#428, `lib/sync/sync-check.ts`): the
 * echo comes back to the sender alone, after every frame it sent before
 * the check was applied and acknowledged, never after a refused one, and
 * at most `SYNC_CHECKS_PER_MINUTE` a minute.
 */
import { afterEach, describe, expect, it } from "bun:test";

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { withClientVersion } from "@/lib/schema-version";
import { SYNC_CHECKS_PER_MINUTE } from "@/lib/security/hocus-document-guard";
import { EMPTY_UPDATE } from "@/lib/sync/check-overtake";
import {
  encodeSyncCheck,
  encodeSyncChecked,
  syncCheckNonce,
} from "@/lib/sync/sync-check";
import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusProvider = InstanceType<ProviderModule["HocuspocusProvider"]>;

/** The real provider (other files mock it); see hocus-client-gate.test.ts. */
const { HocuspocusProvider }: ProviderModule = await import(
  `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
);

const TIMEOUT_MS = 30_000;
const WAIT_MS = 10_000;

let server: SpawnedHocus | null = null;
const providers: HocuspocusProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) provider.destroy();
  await server?.stop();
  server = null;
});

async function waitFor(condition: () => boolean, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

/** What a frame from the server is: an acknowledgement, a stateless payload. */
function kindOf(data: ArrayBuffer): string {
  const decoder = decoding.createDecoder(new Uint8Array(data));
  decoding.readVarString(decoder);
  const type = decoding.readVarUint(decoder);
  if (type === 8) return decoding.readVarInt(decoder) === 1 ? "ack" : "nack";
  if (type === 5) return decoding.readVarString(decoder);
  return `type ${type}`;
}

/** A provider on its own socket, and every frame it receives from now on. */
async function connect(name: string) {
  const document = new Y.Doc();
  const received: string[] = [];
  const closes: string[] = [];
  const provider = new HocuspocusProvider({
    url: withClientVersion((server as SpawnedHocus).url),
    name,
    document,
  });
  providers.push(provider);
  provider.on("message", ({ event }: { event: MessageEvent }) =>
    received.push(kindOf(event.data as ArrayBuffer)),
  );
  provider.on("close", ({ event }: { event: { reason: string } }) =>
    closes.push(event.reason),
  );
  await waitFor(() => provider.isSynced, `${name} synced`);
  await waitFor(() => !provider.hasUnsyncedChanges, `${name} acknowledged`);
  received.length = 0;
  return { document, provider, received, closes };
}

const text = (doc: Y.Doc) =>
  doc.getXmlFragment("default").get(0) as Y.XmlElement | undefined;

describe("sync checks against a real Hocus (#428)", () => {
  it(
    "the echo follows the acknowledgement of every frame sent before it",
    async () => {
      server = await spawnHocus();
      const name = crypto.randomUUID();
      const writer = await connect(name);
      const paragraph = new Y.XmlElement("paragraph");
      const inside = new Y.XmlText();
      paragraph.insert(0, [inside]);
      writer.document.getXmlFragment("default").insert(0, [paragraph]);
      // Many frames, one of them large, all sent before the check.
      for (let i = 0; i < 30; i++)
        inside.insert(0, i === 15 ? "x".repeat(200_000) : "a");
      const nonce = syncCheckNonce();
      writer.provider.sendStateless(encodeSyncCheck(nonce));
      const echo = encodeSyncChecked(nonce);
      await waitFor(() => writer.received.includes(echo), "echo");
      const before = writer.received.slice(0, writer.received.indexOf(echo));
      expect(before.filter((kind) => kind === "ack")).toHaveLength(31);
      expect(writer.received.filter((kind) => kind === echo)).toHaveLength(1);
      const reader = await connect(name);
      expect(text(reader.document)?.toString()).toBe(
        text(writer.document)?.toString(),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "the echo comes before the acknowledgement of any frame sent after the check, an empty update included (#464)",
    async () => {
      server = await spawnHocus();
      const name = crypto.randomUUID();
      const writer = await connect(name);
      // A peer: the server flushes broadcasts to it before the echo (#472).
      await connect(name);
      const paragraph = new Y.XmlElement("paragraph");
      const inside = new Y.XmlText();
      paragraph.insert(0, [inside]);
      writer.document.getXmlFragment("default").insert(0, [paragraph]);
      // A large frame keeps the check waiting its turn.
      inside.insert(0, "x".repeat(200_000));
      const nonce = syncCheckNonce();
      writer.provider.sendStateless(encodeSyncCheck(nonce));
      // Right behind it: typing, presence and an empty update.
      for (let i = 0; i < 5; i++) inside.insert(0, "a");
      writer.provider.setAwarenessField("user", { name: "w" });
      const empty = encoding.createEncoder();
      encoding.writeVarString(empty, writer.provider.effectiveName);
      encoding.writeVarUint(empty, 0); // Sync
      encoding.writeVarUint(empty, 2); // update
      encoding.writeVarUint8Array(empty, EMPTY_UPDATE);
      writer.provider.configuration.websocketProvider.send(
        encoding.toUint8Array(empty),
      );
      const acks = () => writer.received.filter((kind) => kind === "ack");
      await waitFor(() => acks().length === 8, "every frame acknowledged");
      const echo = writer.received.indexOf(encodeSyncChecked(nonce));
      expect(echo).toBeGreaterThan(-1);
      // The two frames before the check, then the echo, then the rest.
      expect(
        writer.received.slice(0, echo).filter((kind) => kind === "ack"),
      ).toHaveLength(2);
      expect(writer.closes).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "a frame refused before the check closes the document, and nothing is echoed",
    async () => {
      server = await spawnHocus();
      const writer = await connect(crypto.randomUUID());
      // A node the schema doesn't know: `schema_rejected`.
      writer.document
        .getXmlFragment("default")
        .insert(0, [new Y.XmlElement("script")]);
      const nonce = syncCheckNonce();
      writer.provider.sendStateless(encodeSyncCheck(nonce));
      await waitFor(() => writer.closes.includes("schema_rejected"), "refused");
      // Long enough for an echo the server sent to arrive.
      await Bun.sleep(500);
      expect(writer.received).not.toContain(encodeSyncChecked(nonce));
    },
    TIMEOUT_MS,
  );

  it(
    "the echo goes to the sender alone",
    async () => {
      server = await spawnHocus();
      const name = crypto.randomUUID();
      const [sender, other] = [await connect(name), await connect(name)];
      const nonce = syncCheckNonce();
      sender.provider.sendStateless(encodeSyncCheck(nonce));
      await waitFor(
        () => sender.received.includes(encodeSyncChecked(nonce)),
        "echo",
      );
      // A frame of the other's own, acknowledged after the echo went out.
      other.document.getMap("meta").set("k", 1);
      await waitFor(() => other.received.includes("ack"), "other acked");
      await Bun.sleep(200);
      expect(
        other.received.filter((kind) => kind.startsWith("tinydocy:")),
      ).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    `answers at most ${SYNC_CHECKS_PER_MINUTE} checks a minute per connection, logged`,
    async () => {
      server = await spawnHocus();
      const sender = await connect(crypto.randomUUID());
      for (let i = 0; i < SYNC_CHECKS_PER_MINUTE + 5; i++)
        sender.provider.sendStateless(encodeSyncCheck(syncCheckNonce()));
      const echoes = () =>
        sender.received.filter((kind) =>
          kind.startsWith("tinydocy:sync_checked:"),
        ).length;
      await waitFor(() => echoes() === SYNC_CHECKS_PER_MINUTE, "echoes");
      await waitFor(
        () =>
          (server as SpawnedHocus).stderr().includes("ws_sync_check_refused"),
        "logged",
      );
      await Bun.sleep(200);
      expect(echoes()).toBe(SYNC_CHECKS_PER_MINUTE);
      const lines = (server as SpawnedHocus)
        .stderr()
        .split("\n")
        .filter((line) => line.includes("ws_sync_check_refused"))
        .map((line) => JSON.parse(line));
      expect(lines).toEqual([expect.objectContaining({ why: "rate" })]);
      expect(sender.closes).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
