/**
 * Differential fuzz for the guard's overlap rule: random hand-encoded
 * updates (structs pending on ids nobody sends, overlaps with integrated
 * and pending clocks, collected structs, re-sends, a late client releasing
 * pending structs) go through `DocumentGuard` and, when accepted, into the
 * server's document. After every step a fresh client loads
 * `encodeStateAsUpdate(live)`, which is what the store keeps, and must
 * hold what the live document holds. Clients synced as Hocus syncs them
 * and then fed every broadcast (one from the start, one synced before
 * each step) must hold it too and never hold a pending struct (#399
 * review).
 *
 * Order is compared apart: an item whose origin and right origin could
 * never have been neighbours (no honest client writes one) is ordered by
 * integration order, so a fresh load may order it differently from the
 * live document. That is Yjs's conflict resolution on impossible
 * histories, not content landing elsewhere, and outside this rule.
 */
import { spyOn } from "bun:test";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { yDocToProseMirror } from "@/lib/headless/headless-schema";
import { stateLoads } from "@/lib/hocus-persistence";
import { DocumentGuard } from "@/lib/security/hocus-document-guard";
import { encodeStateWithoutPending } from "@/lib/security/sync-step2-pending";
import { type OverlapHint, parseOverlapHint } from "@/lib/sync/overlap-hint";
import {
  type Content,
  contentLength,
  encodeUpdate,
  type ID,
  type Struct,
} from "@/tests/helpers/raw-yjs-update";

/**
 * A regular document: its `comments` map is any map to the overlap rule
 * (share comments have their own validator and tests).
 */
export const FUZZ_DOCUMENT = "pending-overlap-doc";

export function syncFrame(name: string, update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, name);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarUint(encoder, 2);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A title, a paragraph, and two comment keys by another client. */
export function fuzzBase(): Uint8Array {
  const editor = new Y.Doc();
  editor.clientID = 11;
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", 1 as never);
  heading.insert(0, [new Y.XmlText("Title")]);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("some text")]);
  editor.getXmlFragment("default").insert(0, [heading, paragraph]);
  const alice = new Y.Doc();
  alice.clientID = 22;
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(editor));
  alice.getMap("comments").set("t:T", { v: 1, q: "quoted" });
  alice.getMap("comments").set("k", "alice");
  return Y.encodeStateAsUpdate(alice);
}

/** What a fresh client loading `doc`'s encoded state sees, compared. */
export type FreshCheck =
  | "same"
  | "order-only"
  | "unloadable"
  | "fragment"
  | "comments"
  | "prosemirror"
  /** The connected client holds other content, or a pending struct. */
  | "viewer";

const sortedComments = (doc: Y.Doc) =>
  JSON.stringify(
    Object.entries(doc.getMap("comments").toJSON()).sort(([a], [b]) =>
      a < b ? -1 : 1,
    ),
  );

function proseMirrorOutcome(doc: Y.Doc): string {
  try {
    yDocToProseMirror(doc);
    return "ok";
  } catch (error) {
    return String(error).slice(0, 60);
  }
}

export function compareFreshClient(live: Y.Doc): FreshCheck {
  const state = Y.encodeStateAsUpdate(live);
  if (!stateLoads(state)) return "unloadable";
  const fresh = new Y.Doc();
  Y.applyUpdate(fresh, state);
  if (sortedComments(fresh) !== sortedComments(live)) return "comments";
  if (proseMirrorOutcome(fresh) !== proseMirrorOutcome(live))
    return "prosemirror";
  return compareFragments(fresh, live);
}

function compareFragments(client: Y.Doc, live: Y.Doc): FreshCheck {
  const liveXml = live.getXmlFragment("default").toString();
  const clientXml = client.getXmlFragment("default").toString();
  if (liveXml === clientXml) return "same";
  const letters = (xml: string) => [...xml].sort().join("");
  return letters(liveXml) === letters(clientXml) ? "order-only" : "fragment";
}

/**
 * Whether a connected `client` holds what `live` holds (order apart, as
 * for a fresh load) and holds nothing pending.
 */
function clientMatches(client: Y.Doc, live: Y.Doc): boolean {
  return (
    client.store.pendingStructs === null &&
    sortedComments(client) === sortedComments(live) &&
    compareFragments(client, live) !== "fragment"
  );
}

export type FuzzStats = {
  sent: number;
  accepted: number;
  refused: number;
  /** Steps with structs pending on the server. */
  pendingSteps: number;
  /** `applyUpdate` threw on an accepted update. */
  applyThrows: number;
  checks: Record<FreshCheck, number>;
  /** The first failing seed and step, for a closer look. */
  first: string | null;
};

export function emptyFuzzStats(): FuzzStats {
  return {
    sent: 0,
    accepted: 0,
    refused: 0,
    pendingSteps: 0,
    applyThrows: 0,
    checks: {
      same: 0,
      "order-only": 0,
      unloadable: 0,
      fragment: 0,
      comments: 0,
      prosemirror: 0,
      viewer: 0,
    },
    first: null,
  };
}

const ATTACKERS = [500, 501, 502] as const;
/** A client nobody ever sends: whatever waits on it stays pending. */
const MISSING = 600;
/** A client sent now and then: releases what waits on it. */
const LATE = 601;

export type EpisodeOptions = {
  /**
   * Also send delete sets over random server clocks, so the server
   * collects structs (children of deleted types) and splits items.
   */
  deletes?: boolean;
  /**
   * Aim most ids at map entries (element attributes and `comments` keys),
   * so items land in, split and reorder keys' chains (#399).
   */
  maps?: boolean;
};

/** One episode; returns when a check fails or the steps run out. */
export async function runOverlapEpisode(
  seed: number,
  stats: FuzzStats,
  { deletes = false, maps = false }: EpisodeOptions = {},
): Promise<void> {
  const random = mulberry32(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(random() * list.length)];
  const between = (low: number, high: number) =>
    low + Math.floor(random() * (high - low + 1));

  const server = new Y.Doc();
  server.clientID = 99;
  Y.applyUpdate(server, fuzzBase());
  const guard = new DocumentGuard({
    maxDocumentBytes: () => 1e9,
    maxAwarenessStateBytes: 4096,
  });
  await guard.afterLoadDocument({
    document: server,
    documentName: FUZZ_DOCUMENT,
  } as never);
  const accepted: Uint8Array[] = [];
  let lateClock = 0;
  const synced = () => {
    const client = new Y.Doc();
    Y.applyUpdate(client, encodeStateWithoutPending(server));
    return client;
  };
  const viewer = synced();
  let joiner = viewer;
  server.on("update", (update: Uint8Array) => {
    Y.applyUpdate(viewer, update);
    if (joiner !== viewer) Y.applyUpdate(joiner, update);
  });

  const mapEntryId = (): ID | null => {
    const entries: Y.Item[] = [];
    for (const structs of server.store.clients.values())
      for (const struct of structs)
        if (struct instanceof Y.Item && struct.parentSub !== null)
          entries.push(struct);
    if (entries.length === 0) return null;
    const entry = pick(entries);
    return {
      client: entry.id.client,
      clock: entry.id.clock + between(0, entry.length - 1),
    };
  };
  const existingId = (): ID | null => {
    if (maps && chance(0.7)) {
      const id = mapEntryId();
      if (id) return id;
    }
    const clients = [...server.store.clients.entries()].filter(
      ([, structs]) => structs.length > 0,
    );
    if (clients.length === 0) return null;
    const [client, structs] = pick(clients);
    const struct = pick(structs);
    return { client, clock: struct.id.clock + between(0, struct.length - 1) };
  };
  const content = (): Content => {
    const roll = random();
    if (roll < 0.3) return { k: "string", s: pick(["z", "zz", "zzz"]) };
    if (roll < 0.5)
      return { k: "any", vals: [{ v: 1 }, "forged"].slice(0, between(1, 2)) };
    if (roll < 0.7) return { k: "type", ref: 3, name: "paragraph" };
    if (roll < 0.8) return { k: "type", ref: 6 };
    return { k: "deleted", len: between(1, 2) };
  };
  const anchor = (client: number, clock: number) => {
    const roll = random();
    if (maps && roll < 0.6) {
      // Pending on the late client's next clocks, which may be map entries.
      if (roll < 0.1)
        return {
          rightOrigin: { client: LATE, clock: lateClock + between(0, 1) },
        };
      const id = mapEntryId();
      // Both origins, as text typed between two characters has.
      if (id && roll < 0.2)
        return {
          origin: chance(0.5)
            ? { client: LATE, clock: lateClock + between(0, 1) }
            : (mapEntryId() ?? id),
          rightOrigin: id,
        };
      if (id) return roll < 0.35 ? { origin: id } : { rightOrigin: id };
    }
    if (roll < 0.15) return { parent: "default" };
    if (roll < 0.3)
      return { parent: "comments", parentSub: pick(["t:T", "k", "x"]) };
    if (roll < 0.4)
      return { parent: { client: MISSING, clock: between(0, 3) } };
    if (roll < 0.5) return { parent: { client: LATE, clock: between(0, 4) } };
    if (roll < 0.6 && clock > 0)
      return { origin: { client, clock: clock - 1 } };
    if (roll < 0.7) return { origin: { client: LATE, clock: between(0, 4) } };
    if (roll < 0.75)
      return { origin: { client: MISSING, clock: between(0, 3) } };
    const id = existingId();
    if (!id) return { parent: "default" };
    if (roll < 0.85) return { origin: id };
    if (roll < 0.92) return { rightOrigin: id };
    return { parent: id };
  };
  const send = async (update: Uint8Array) => {
    stats.sent++;
    try {
      await guard.beforeHandleMessage({
        documentName: FUZZ_DOCUMENT,
        update: syncFrame(FUZZ_DOCUMENT, update),
        requestHeaders: new Headers(),
        document: server,
        connection: {},
      } as never);
    } catch {
      stats.refused++;
      return false;
    }
    stats.accepted++;
    accepted.push(update);
    try {
      Y.applyUpdate(server, update);
    } catch (error) {
      stats.applyThrows++;
      stats.first ??= `seed ${seed}: apply threw ${String(error).slice(0, 80)}`;
    }
    return true;
  };

  const steps = between(4, deletes ? 24 : 14);
  for (let step = 0; step < steps; step++) {
    const roll = random();
    if (roll < 0.12) {
      // The late client's paragraphs: a chain at the top level.
      const count = between(1, 3);
      const structs: Struct[] = [];
      const entry = maps && chance(0.5) ? mapEntryId() : null;
      if (entry)
        // Or one value set on a key, releasing what waits on it.
        structs.push({
          kind: "item",
          origin: entry,
          content: { k: "any", vals: ["late"] },
        });
      for (let i = 0; i < (entry ? 0 : count); i++) {
        const clock = lateClock + i;
        const paragraph: Content = { k: "type", ref: 3, name: "paragraph" };
        structs.push(
          clock === 0
            ? { kind: "item", parent: "default", content: paragraph }
            : {
                kind: "item",
                origin: { client: LATE, clock: clock - 1 },
                content: paragraph,
              },
        );
      }
      if (
        await send(encodeUpdate([{ client: LATE, clock: lateClock, structs }]))
      )
        lateClock += structs.length;
    } else if (deletes && roll < 0.3) {
      // A delete of one or two clocks anywhere: types, map entries, halves.
      const id = existingId();
      if (id)
        await send(
          encodeUpdate(
            [],
            [{ client: id.client, ranges: [[id.clock, between(1, 2)]] }],
          ),
        );
    } else if (roll < (deletes ? 0.38 : 0.2) && accepted.length > 0) {
      // A re-send of accepted updates, whole or merged.
      await send(
        chance(0.5)
          ? pick(accepted)
          : Y.mergeUpdates([pick(accepted), pick(accepted)]),
      );
    } else {
      const client = pick(ATTACKERS);
      const state = Y.getState(server.store, client);
      const clock = Math.max(0, state + between(-2, 2));
      const structs: Struct[] = [];
      for (let i = 0, count = between(1, 3); i < count; i++) {
        if (chance(0.08)) {
          structs.push({ kind: "gc", len: between(1, 2) });
          continue;
        }
        const at =
          clock +
          structs.reduce(
            (sum, struct) =>
              sum +
              (struct.kind === "item"
                ? contentLength(struct.content)
                : struct.len),
            0,
          );
        structs.push({
          kind: "item",
          ...anchor(client, at),
          content: content(),
        });
      }
      await send(encodeUpdate([{ client, clock, structs }]));
    }
    if (server.store.pendingStructs) stats.pendingSteps++;
    const check =
      clientMatches(viewer, server) && clientMatches(joiner, server)
        ? compareFreshClient(server)
        : "viewer";
    joiner = synced();
    stats.checks[check]++;
    if (check !== "same" && check !== "order-only") {
      stats.first ??= `seed ${seed} step ${step}: ${check}`;
      return;
    }
  }
}

/** A server document behind a `DocumentGuard`, as Hocus loads it. */
export async function guardedServer(
  state: Uint8Array = fuzzBase(),
  options: Partial<ConstructorParameters<typeof DocumentGuard>[0]> = {},
) {
  const server = new Y.Doc();
  server.clientID = 99;
  Y.applyUpdate(server, state);
  const guard = new DocumentGuard({
    maxDocumentBytes: () => 1e9,
    maxAwarenessStateBytes: 4096,
    ...options,
  });
  await guard.afterLoadDocument({
    document: server,
    documentName: FUZZ_DOCUMENT,
  } as never);
  /** Overlap hints the guard sent, in order. */
  const hints: OverlapHint[] = [];
  const connection = {
    sendStateless: (payload: string) => {
      const hint = parseOverlapHint(payload);
      if (hint) hints.push(hint);
    },
  };
  /** Sends `update` as one connection would: "ok" or the close reason. */
  const send = async (update: Uint8Array, origin?: unknown) => {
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
    Y.applyUpdate(server, update, origin);
    return "ok";
  };
  return { server, send, hints };
}

/** Silences the guard's logs; returns the restore. */
export const quiet = () => {
  const spies = [
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(console, "info").mockImplementation(() => {}),
  ];
  return () => {
    for (const spy of spies) spy.mockRestore();
  };
};

/** A client `id` holding `state`. */
export function clientOf(id: number, state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = id;
  Y.applyUpdate(doc, state);
  return doc;
}

/** The updates `change` makes in `doc`, merged. */
export function captured(doc: Y.Doc, change: () => void): Uint8Array {
  const updates: Uint8Array[] = [];
  const listen = (update: Uint8Array) => updates.push(update);
  doc.on("update", listen);
  change();
  doc.off("update", listen);
  return Y.mergeUpdates(updates);
}

/** The paragraph's text in {@link fuzzBase}. */
export const paragraphText = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").get(1) as Y.XmlElement).get(0) as Y.XmlText;
