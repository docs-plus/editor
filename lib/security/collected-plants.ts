import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

/**
 * Collected (GC) structs someone wrote at another person's next clocks
 * (#421).
 *
 * A GC struct says only "these clocks were collected": no placement, no
 * content. So a plant needs nothing guessed, only a person's client id and
 * next clock (their last awareness state shows both). An attacker sends
 * one as is, or writes items there inside a paragraph of their own and
 * deletes that paragraph in the same update, which the server collects
 * itself. While the person is away, the server takes it like any other
 * write, and then:
 * - their frames over those clocks are skipped as repeats, and their next
 *   ones (anchored on their own items there) are collected as Yjs
 *   integrates them, since their left neighbour is collected;
 * - the server's sync step 2 deletes the clocks on their side too: Yjs
 *   counts every GC struct as deleted in a document's delete set.
 *
 * It can't be refused when it arrives: honest clients write clocks the
 * server has never seen as collected too. Yjs collects the content of
 * whatever a deleted type held, so text typed into a paragraph and deleted
 * with it offline, or in one transaction, goes out collected.
 *
 * So the server remembers, per document, the clocks an update wrote as
 * collected past the server's state: GC structs it sent, and items it
 * wrote that the server collected in the same transaction (suspect runs).
 * Clocks the server collects for any other reason never count: the guard
 * collects forged map entries itself, under live parents
 * (`map-entry-shape.ts`), and honest device copies re-send them; and an
 * item that lands next to collected text a concurrent delete took is
 * collected as it integrates.
 *
 * Over a suspect run:
 * - an update placing an item in a type that is live on the server
 *   ({@link placement}) is writing over a plant: Yjs collects an item into
 *   a GC struct only once its parent is deleted, and the deleting
 *   client's delete set travels with it (`update-overlap.ts` refuses it
 *   with a hint, `kind: "gc"`);
 * - an update anchoring an item on its own client's suspect clocks
 *   ({@link anchoredOnSuspect}) is continuing past one, unless its other
 *   neighbour shows it sits in a deleted type: refused the same way, from
 *   the run's start. With no other neighbour (typing at the end of a
 *   line) the server can't tell it from an honest race: a tab typing on
 *   in a paragraph another tab of the same device deleted with its
 *   unsynced text. That one is refused too; it re-issues and converges,
 *   the paragraph stays deleted.
 *
 * The server's sync step 2 also leaves suspect runs out of its delete set
 * ({@link keepingSuspects}). Honest copies lose nothing: whatever Yjs
 * collected sits under a deleted item the delete set still names, and
 * deleting that deletes everything under it.
 *
 * Suspect runs are stored with the document (`hocus-persistence.ts`), so
 * they survive an unload and a restart. Per client, at most
 * {@link MAX_RUNS_PER_CLIENT} runs are kept apart; past that they merge
 * into one run from the first to the last, which only ever widens what
 * counts as suspect (it fails closed). Lookups are binary searches.
 */

/** Runs kept apart per client before they merge into one. */
export const MAX_RUNS_PER_CLIENT = 64;

/** `[from0, to0, from1, to1, …]`: sorted, apart (touching runs merge). */
type Runs = number[];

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

/** Adds `[from, to)` to `runs`, merging what it touches. */
function addRun(runs: Runs, from: number, to: number): void {
  // Runs that end at or after `from` and start at or before `to` merge.
  let first = firstEndingAfter(runs, from - 1);
  let start = from;
  let end = to;
  let last = first;
  while (last * 2 < runs.length && runs[last * 2] <= end) {
    start = Math.min(start, runs[last * 2]);
    end = Math.max(end, runs[last * 2 + 1]);
    last++;
  }
  runs.splice(first * 2, (last - first) * 2, start, end);
  if (runs.length > MAX_RUNS_PER_CLIENT * 2) {
    first = runs[0];
    end = runs[runs.length - 1];
    runs.splice(0, runs.length, first, end);
  }
}

/** Per document, per client: suspect runs. */
const suspects = new WeakMap<Y.Doc, Map<number, Runs>>();

function record(document: Y.Doc, client: number, from: number, to: number) {
  if (to <= from) return;
  let byClient = suspects.get(document);
  if (!byClient) {
    byClient = new Map();
    suspects.set(document, byClient);
  }
  const runs = byClient.get(client) ?? [];
  addRun(runs, from, to);
  byClient.set(client, runs);
}

/**
 * Per client, the clocks past the server's state that a decoded update's
 * GC structs write (pending ones too: they integrate once the gap fills).
 */
export function unseenCollectedRuns(
  structs: readonly unknown[],
  document: Y.Doc,
): Map<number, [from: number, to: number][]> {
  const runs = new Map<number, [number, number][]>();
  for (const struct of structs) {
    if (!(struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    const from = Math.max(clock, Y.getState(document.store, client));
    const to = clock + struct.length;
    if (to <= from) continue;
    const list = runs.get(client) ?? [];
    list.push([from, to]);
    runs.set(client, list);
  }
  return runs;
}

/** Records what {@link unseenCollectedRuns} found, once the update is taken. */
export function recordSuspectRuns(
  document: Y.Doc,
  runs: ReadonlyMap<number, readonly (readonly [number, number])[]>,
): void {
  for (const [client, list] of runs)
    for (const [from, to] of list) record(document, client, from, to);
}

/**
 * Records, after each transaction, the clocks it wrote past the earlier
 * state that it also deleted and Yjs collected: items an update wrote
 * inside a type it deleted. Returns the stop.
 */
export function watchCollectedWrites(document: Y.Doc): () => void {
  const onCleanup = (transaction: Y.Transaction) => {
    for (const [client, deletes] of transaction.deleteSet.clients) {
      const before = transaction.beforeState.get(client) ?? 0;
      const after = transaction.afterState.get(client) ?? 0;
      if (after <= before) continue;
      const structs = document.store.clients.get(client);
      if (!structs) continue;
      for (const { clock, len } of deletes) {
        const from = Math.max(clock, before);
        const to = Math.min(clock + len, after);
        for (
          let index = from < to ? Y.findIndexSS(structs, from) : structs.length;
          index < structs.length && structs[index].id.clock < to;
          index++
        ) {
          const struct = structs[index];
          if (struct instanceof Y.Item) continue;
          record(
            document,
            client,
            Math.max(from, struct.id.clock),
            Math.min(to, struct.id.clock + struct.length),
          );
        }
      }
    }
  };
  document.on("afterTransactionCleanup", onCleanup);
  return () => document.off("afterTransactionCleanup", onCleanup);
}

/** Whether `document` has any suspect run. */
export function hasSuspects(document: Y.Doc): boolean {
  return (suspects.get(document)?.size ?? 0) > 0;
}

/**
 * The first clock of the suspect run holding `client`'s `clock`, when the
 * server holds that clock collected; else null.
 */
export function suspectRunStart(
  document: Y.Doc,
  client: number,
  clock: number,
): number | null {
  const runs = suspects.get(document)?.get(client);
  if (!runs || clock >= Y.getState(document.store, client)) return null;
  const index = firstEndingAfter(runs, clock);
  if (index * 2 >= runs.length || runs[index * 2] > clock) return null;
  const structs = document.store.clients.get(client);
  if (!structs || structs[Y.findIndexSS(structs, clock)] instanceof Y.Item)
    return null;
  return runs[index * 2];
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
 * The first clock of a suspect run `item` is anchored on under its own
 * client (its left or right neighbour), or null; never for an item whose
 * other neighbour sits in a deleted type.
 */
export function anchoredOnSuspect(
  item: Y.Item,
  document: Y.Doc,
): number | null {
  const runs = suspects.get(document)?.get(item.id.client);
  if (!runs) return null;
  for (const id of [item.origin, item.rightOrigin]) {
    if (!id || id.client !== item.id.client) continue;
    const start = suspectRunStart(document, id.client, id.clock);
    if (start === null) continue;
    return placement(item, document) === "deleted" ? null : start;
  }
  return null;
}

/** A GC struct the delete set leaves out. */
class KeptGC extends Y.GC {
  override get deleted() {
    return false;
  }
}

/**
 * `encode()` (synchronous) with the GC structs over suspect runs left out
 * of every delete set it writes; the store is restored before it returns.
 */
export function keepingSuspects<T>(document: Y.Doc, encode: () => T): T {
  const byClient = suspects.get(document);
  if (!byClient) return encode();
  const swapped: [structs: (Y.Item | Y.GC)[], index: number, gc: Y.GC][] = [];
  try {
    for (const [client, runs] of byClient) {
      const structs = document.store.clients.get(client);
      if (!structs) continue;
      const state = Y.getState(document.store, client);
      for (let run = 0; run < runs.length; run += 2) {
        const [from, to] = [runs[run], runs[run + 1]];
        if (from >= state) break;
        for (
          let index = Y.findIndexSS(structs, from);
          index < structs.length && structs[index].id.clock < to;
          index++
        ) {
          const struct = structs[index];
          if (struct instanceof Y.Item || struct instanceof KeptGC) continue;
          structs[index] = new KeptGC(struct.id, struct.length);
          swapped.push([structs, index, struct]);
        }
      }
    }
    return encode();
  } finally {
    for (const [structs, index, gc] of swapped) structs[index] = gc;
  }
}

/** `document`'s suspect runs, encoded to store with it, or null without any. */
export function encodeSuspects(document: Y.Doc): Uint8Array | null {
  const byClient = suspects.get(document);
  if (!byClient || byClient.size === 0) return null;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, byClient.size);
  for (const [client, runs] of byClient) {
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
 * Adds stored suspect runs ({@link encodeSuspects}) to `document`. Bytes
 * that don't decode are ignored: the record only ever narrows what passes.
 */
export function restoreSuspects(document: Y.Doc, bytes: Uint8Array): void {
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
  for (const [client, from, to] of restored) record(document, client, from, to);
}
