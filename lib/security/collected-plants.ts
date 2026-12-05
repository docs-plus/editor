import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

/**
 * Collected (GC) structs someone wrote at another person's next clocks
 * (#421).
 *
 * A GC struct says only "these clocks were collected": no placement, no
 * content. Anyone who knows a person's client id and next clock (their
 * last awareness state shows both) can make the server hold those clocks
 * collected while the person is away, with nothing to guess:
 * - by sending a GC struct there;
 * - by writing items there that integrate collected: anchored on a
 *   collected struct, or inside a type that is already deleted;
 * - by writing items there inside a type of their own, and deleting that
 *   type then or later: Yjs collects what a deleted type holds.
 *
 * Then the person's frames over those clocks are skipped as repeats, their
 * next ones (anchored on their own items there) are collected as Yjs
 * integrates them, and the server's sync step 2 deletes the clocks on
 * their side too: Yjs counts every GC struct as deleted in a document's
 * delete set.
 *
 * None of it can be refused when it arrives, and the server can't tell
 * afterwards who made a collected struct: honest clients write unseen
 * clocks as collected too (text typed into a paragraph and deleted with
 * it, offline or in one transaction), and any delete of a paragraph
 * collects what other people typed in it. So every collected struct counts
 * as a possible plant, but one: clocks the guard collected itself
 * ({@link markGuardCollected}: forged map entries, `map-entry-shape.ts`),
 * which honest device copies may re-send under a live map.
 *
 * Over a collected struct:
 * - an update placing an item in a type that is live on the server
 *   ({@link placement}) is writing over a plant: Yjs collects an item only
 *   once its parent is deleted, so an honest re-send lands in a deleted
 *   type (`update-overlap.ts` refuses it with a hint, `kind: "gc"`);
 * - an update writing new clocks anchored on its own client's last
 *   clocks, collected ({@link anchoredOnCollected}), is continuing past
 *   one (a reconnect sends what follows a plant, anchored on it): refused
 *   the same way, from the start of those collected clocks. Not when its
 *   other neighbour shows it sits in a deleted type, nor when the same
 *   connection wrote those clocks ({@link watchWriters}): someone else
 *   deleted the paragraph it is typing in. Otherwise the server can't tell
 *   it from that race after a reconnect or from another tab (sharing the
 *   offline copy); the session re-issues its clocks from there under a
 *   fresh client id and converges, the paragraph stays deleted.
 *
 * The server's sync step 2 leaves collected clocks out of its delete set
 * ({@link leavingCollectedOut}), except the guard's own. Honest copies
 * lose nothing: Yjs collects only what sits under a deleted item that
 * stays in the delete set, and deleting that deletes everything under it.
 *
 * The guard's runs are stored with the document (`hocus-persistence.ts`),
 * so they survive an unload and a restart. A document keeps at most
 * {@link MAX_GUARD_RUNS} of them; past that, further ones aren't kept and
 * count as possible plants (it fails closed).
 */

/** Runs of clocks the guard collected that one document keeps. */
export const MAX_GUARD_RUNS = 1024;

/** `[from0, to0, from1, to1, …]`: sorted, apart (touching runs merge). */
type Runs = number[];

/** Per document: run count, and per client, the guard's runs. */
type GuardRuns = { count: number; byClient: Map<number, Runs> };

const guardRuns = new WeakMap<Y.Doc, GuardRuns>();

/** Index (in runs) of the first run that ends after `clock`. */
function firstEndingAfter(runs: Runs, clock: number): number {
  let low = 0;
  let high = runs.length / 2;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (runs[middle * 2 + 1] <= clock) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Records that the guard collected `client`'s clocks `[from, to)` itself.
 * Ignored once the document holds {@link MAX_GUARD_RUNS} runs.
 */
export function markGuardCollected(
  document: Y.Doc,
  client: number,
  from: number,
  to: number,
): void {
  if (to <= from) return;
  let record = guardRuns.get(document);
  if (!record) {
    record = { count: 0, byClient: new Map() };
    guardRuns.set(document, record);
  }
  const runs = record.byClient.get(client) ?? [];
  // Runs that touch `[from, to)` merge into one.
  const first = firstEndingAfter(runs, from - 1);
  let last = first;
  let start = from;
  let end = to;
  while (last * 2 < runs.length && runs[last * 2] <= end) {
    start = Math.min(start, runs[last * 2]);
    end = Math.max(end, runs[last * 2 + 1]);
    last++;
  }
  const added = 1 - (last - first);
  if (added > 0 && record.count >= MAX_GUARD_RUNS) return;
  runs.splice(first * 2, (last - first) * 2, start, end);
  record.count += added;
  record.byClient.set(client, runs);
}

/** The first of `runs` ending after `clock`, and whether it holds it. */
function guardRunAt(
  runs: Runs | undefined,
  clock: number,
): { index: number; held: boolean } {
  if (!runs) return { index: 0, held: false };
  const index = firstEndingAfter(runs, clock);
  return { index, held: index * 2 < runs.length && runs[index * 2] <= clock };
}

/** Whether the guard collected `client`'s `clock` itself. */
export function isGuardCollected(
  document: Y.Doc,
  client: number,
  clock: number,
): boolean {
  return guardRunAt(guardRuns.get(document)?.byClient.get(client), clock).held;
}

/** Collected structs passed over when looking for a run's start. */
const MAX_WALK = 64;

/**
 * Who wrote a client's last clocks, while the document is loaded: the
 * writer (a connection, held weakly) and the first of the clocks it wrote
 * in a row up to the client's state.
 */
type LastWriter = { writer: WeakRef<object>; from: number };

const lastWriters = new WeakMap<Y.Doc, Map<number, LastWriter>>();

/**
 * The writer behind a transaction origin: Hocus's `{ source:
 * "connection", connection }`, or the origin itself when it is an object.
 */
export function writerOf(origin: unknown): object | null {
  if (typeof origin !== "object" || origin === null) return null;
  const { source, connection } = origin as {
    source?: unknown;
    connection?: unknown;
  };
  return source === "connection" &&
    typeof connection === "object" &&
    connection !== null
    ? connection
    : origin;
}

/**
 * Records, after each transaction, which writer wrote each client's new
 * clocks ({@link writerOf} its origin). Returns the stop.
 */
export function watchWriters(document: Y.Doc): () => void {
  const onTransaction = (transaction: Y.Transaction) => {
    const writer = writerOf(transaction.origin);
    let byClient = lastWriters.get(document);
    for (const [client, after] of transaction.afterState) {
      const before = transaction.beforeState.get(client) ?? 0;
      if (after <= before) continue;
      if (!byClient) {
        byClient = new Map();
        lastWriters.set(document, byClient);
      }
      const last = byClient.get(client);
      if (!writer) byClient.delete(client);
      else if (last?.writer.deref() !== writer)
        byClient.set(client, { writer: new WeakRef(writer), from: before });
    }
  };
  document.on("afterTransaction", onTransaction);
  return () => document.off("afterTransaction", onTransaction);
}

/** Whether `writer` wrote `client`'s clocks from `clock` to its state. */
function wroteSince(
  document: Y.Doc,
  client: number,
  clock: number,
  writer: object | null,
): boolean {
  const last = lastWriters.get(document)?.get(client);
  return (
    writer !== null && last?.writer.deref() === writer && last.from <= clock
  );
}

/**
 * When the server holds `client`'s `clock` collected, and not by the
 * guard: the first clock of the collected structs around it (stopping at
 * an item, a clock the guard collected, or {@link MAX_WALK} structs back);
 * else null.
 */
export function collectedRunStart(
  document: Y.Doc,
  client: number,
  clock: number,
): number | null {
  if (clock >= Y.getState(document.store, client)) return null;
  const structs = document.store.clients.get(client);
  if (!structs) return null;
  let index = Y.findIndexSS(structs, clock);
  if (structs[index] instanceof Y.Item) return null;
  const runs = guardRuns.get(document)?.byClient.get(client);
  const guard = guardRunAt(runs, clock);
  if (guard.held) return null;
  for (
    let walked = 0;
    walked < MAX_WALK && index > 0 && !(structs[index - 1] instanceof Y.Item);
    walked++
  )
    index--;
  let start = structs[index].id.clock;
  // The guard's run just before `clock` ends the collected clocks there.
  if (runs && guard.index > 0)
    start = Math.max(start, runs[(guard.index - 1) * 2 + 1]);
  return start;
}

/** Where an item goes, as far as the server can tell. */
export type Placement = "live" | "deleted" | "unknown";

/** A type's placement: a root, or held by an item deleted or not. */
const typePlacement = (type: unknown): Placement =>
  !(type instanceof Y.AbstractType)
    ? "unknown"
    : type._item === null || !type._item.deleted
      ? "live"
      : "deleted";

/** The server's struct at `id`, or null when it doesn't hold that clock. */
function heldStruct(document: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(document.store, id.client)) return null;
  // Typed as an item; a GC struct at that clock comes back as is.
  const struct: unknown = Y.getItem(document.store, id);
  return struct instanceof Y.Item || struct instanceof Y.GC ? struct : null;
}

/**
 * Whether a decoded (not integrated) item goes into a type that is live
 * on the server, or deleted: its encoded parent, or the parent of a
 * neighbour it is anchored on. Unknown when its neighbours are collected
 * or not held.
 */
export function placement(item: Y.Item, document: Y.Doc): Placement {
  if (item.origin === null && item.rightOrigin === null) {
    const parent = item.parent as unknown;
    if (typeof parent === "string") return "live";
    if (!(parent instanceof Y.ID)) return "unknown";
    const holder = heldStruct(document, parent);
    if (!(holder instanceof Y.Item)) return "unknown";
    return holder.deleted || !(holder.content instanceof Y.ContentType)
      ? "deleted"
      : "live";
  }
  for (const id of [item.origin, item.rightOrigin]) {
    const neighbour = id && heldStruct(document, id);
    if (neighbour instanceof Y.Item) return typePlacement(neighbour.parent);
  }
  return "unknown";
}

/**
 * Whether the server holds `client`'s clocks collected from `clock` to its
 * state: no item after them (checked over {@link MAX_WALK} structs; past
 * that, taken as yes).
 */
function collectedToState(
  document: Y.Doc,
  client: number,
  clock: number,
): boolean {
  const structs = document.store.clients.get(client);
  if (!structs) return false;
  let index = Y.findIndexSS(structs, clock);
  for (let walked = 0; index < structs.length; index++, walked++) {
    if (structs[index] instanceof Y.Item) return false;
    if (walked >= MAX_WALK) return true;
  }
  return true;
}

/**
 * For an item writing clocks the server doesn't hold, anchored (its left
 * or right neighbour) on its own client's last clocks, collected: the
 * start of those collected clocks ({@link collectedRunStart}), or null.
 * Never for an item whose other neighbour sits in a deleted type, nor for
 * one `writer` sends after writing those clocks itself
 * ({@link watchWriters}): someone else's delete collected them while it
 * typed on.
 *
 * Only the last clocks: a plant at someone's next clocks is always past
 * everything the server took from them, and their reconnect sends what
 * follows it, anchored on it. Text of theirs collected earlier by someone
 * else's delete, which offline edits often sit next to, is not.
 */
export function anchoredOnCollected(
  item: Y.Item,
  document: Y.Doc,
  writer: object | null = null,
): number | null {
  const { client, clock } = item.id;
  if (clock + item.length <= Y.getState(document.store, client)) return null;
  for (const id of [item.origin, item.rightOrigin]) {
    if (!id || id.client !== client) continue;
    const start = collectedRunStart(document, client, id.clock);
    if (
      start === null ||
      !collectedToState(document, client, id.clock) ||
      wroteSince(document, client, start, writer)
    )
      continue;
    return placement(item, document) === "deleted" ? null : start;
  }
  return null;
}

/** Whether `document` holds any collected struct; stops at the first. */
export function holdsCollected(document: Y.Doc): boolean {
  for (const structs of document.store.clients.values())
    for (const struct of structs) if (!(struct instanceof Y.Item)) return true;
  return false;
}

const gcDeleted = Object.getOwnPropertyDescriptor(Y.GC.prototype, "deleted");

/**
 * `encode()` (synchronous) with every GC struct but the guard's left out
 * of the delete sets it writes. Yjs builds a delete set from each struct's
 * `deleted`, which a GC struct always answers true; it answers here
 * whether the guard collected all of its clocks.
 */
export function leavingCollectedOut<T>(document: Y.Doc, encode: () => T): T {
  if (!gcDeleted) return encode();
  const byClient = guardRuns.get(document)?.byClient;
  Object.defineProperty(Y.GC.prototype, "deleted", {
    configurable: true,
    get(this: Y.GC) {
      const runs = byClient?.get(this.id.client);
      const guard = guardRunAt(runs, this.id.clock);
      return (
        runs !== undefined &&
        guard.held &&
        runs[guard.index * 2 + 1] >= this.id.clock + this.length
      );
    },
  });
  try {
    return encode();
  } finally {
    Object.defineProperty(Y.GC.prototype, "deleted", gcDeleted);
  }
}

/** The guard's runs for `document`, encoded to store, or null without any. */
export function encodeGuardCollected(document: Y.Doc): Uint8Array | null {
  const record = guardRuns.get(document);
  if (!record || record.count === 0) return null;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, record.byClient.size);
  for (const [client, runs] of record.byClient) {
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, runs.length / 2);
    let last = 0;
    for (let run = 0; run < runs.length; run += 2) {
      encoding.writeVarUint(encoder, runs[run] - last);
      encoding.writeVarUint(encoder, runs[run + 1] - runs[run]);
      last = runs[run + 1];
    }
  }
  return encoding.toUint8Array(encoder);
}

/**
 * Adds stored runs ({@link encodeGuardCollected}) to `document`. Bytes that
 * don't decode are ignored: those clocks then count as possible plants.
 */
export function restoreGuardCollected(
  document: Y.Doc,
  bytes: Uint8Array,
): void {
  const restored: [number, number, number][] = [];
  try {
    const decoder = decoding.createDecoder(bytes);
    for (let clients = decoding.readVarUint(decoder); clients > 0; clients--) {
      const client = decoding.readVarUint(decoder);
      let last = 0;
      for (let runs = decoding.readVarUint(decoder); runs > 0; runs--) {
        const from = last + decoding.readVarUint(decoder);
        last = from + decoding.readVarUint(decoder);
        restored.push([client, from, last]);
      }
    }
  } catch {
    return;
  }
  for (const [client, from, to] of restored)
    markGuardCollected(document, client, from, to);
}
