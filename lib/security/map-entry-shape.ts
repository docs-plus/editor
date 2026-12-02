import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { pendingByClient } from "@/lib/security/update-overlap";
import {
  createMapKeyResolver,
  createUpdateLookup,
  type MapKeyResolver,
  type UpdateDeleteSet,
  type UpdateLookup,
  type UpdateStructs,
} from "@/lib/security/update-roots";

/**
 * The shape of a map entry (a `Y.Map` value or an element attribute) as
 * Yjs writes it, checked before every update is applied (#399).
 *
 * A key is a chain of items, and its value is the rightmost. Yjs writes
 * every value as one item of length 1, anchored after the key's current
 * value with no right origin (`typeMapSet`; undo's redo also writes no
 * right origin). Two shapes are never written by an honest client:
 * - an entry with a right origin, or any item whose right origin is an
 *   entry (honest neighbours share a parent and key). It sits inside the
 *   chain, and its origin and right origin need not have been neighbours,
 *   so Yjs orders the chain by arrival: the live document and a fresh load
 *   of its stored state disagree on the key's value;
 * - an entry holding more than one live value. A split leaves its left
 *   half live beside the value (`map-entry-split.ts`), and the halves
 *   reorder the chain the same way. Only a deleted run is longer than 1:
 *   undo keeps the content of the values it replaced and Yjs merges them,
 *   and every update that carries such a run also deletes it.
 *
 * Seed 29703 of the overlap fuzz forged both: the heading's `level` stayed
 * "forged" in the live document and was gone for every fresh client.
 *
 * An item's key comes from its origin, so it is not known while the origin
 * is pending or not sent yet. Honest text typed before a sync step 2 is
 * such an item, so the guard never refuses one. It checks the item when an
 * update would release it instead. An item the update writes is refused.
 * A pending struct the update releases is not the sender's doing (anyone
 * can anchor one on another person's next clock, even under that person's
 * client id), so the update is never refused for it:
 * - it is collected before the update is applied: a GC over its clocks,
 *   which Yjs keeps out of every chain. A copy of it the update carries is
 *   a release, not a write (a client that held the struct pending re-sends
 *   it): the overlap check has already matched it against the pending
 *   copy, and the GC makes both duplicates;
 * - when that GC would also cover clocks the update writes (a struct
 *   planted at the sender's own next clocks), the planted client's pending
 *   structs are dropped instead, so the sender's own clocks land and its
 *   next ones stay free.
 *
 * Clients never hold the server's pending structs (`sync-step2-pending.ts`
 * leaves them out of sync step 2), so every client sees only the outcome.
 */

/**
 * Sorted, merged clock runs per client, built once per update so a query
 * is a binary search (a sort per item was quadratic, #399 review).
 */
export class ClockRuns {
  private readonly runs = new Map<number, number[]>();

  /** `add` every run, then query: runs are merged on first use. */
  private sorted = false;

  add(client: number, from: number, to: number): void {
    if (to <= from) return;
    const list = this.runs.get(client) ?? [];
    list.push(from, to);
    this.runs.set(client, list);
    this.sorted = false;
  }

  /** `[start0, end0, start1, end1, …]`, sorted and merged. */
  private list(client: number): number[] | undefined {
    if (!this.sorted) {
      for (const [key, flat] of this.runs) this.runs.set(key, merge(flat));
      this.sorted = true;
    }
    return this.runs.get(client);
  }

  /** Index of the first run that ends after `clock`. */
  private firstEndingAfter(list: number[], clock: number): number {
    let low = 0;
    let high = list.length / 2;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle * 2 + 1] <= clock) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** Whether the runs cover every clock of `client` in `[from, to)`. */
  covers(client: number, from: number, to: number): boolean {
    if (to <= from) return true;
    const list = this.list(client);
    if (!list) return false;
    const index = this.firstEndingAfter(list, from);
    return (
      index * 2 < list.length &&
      list[index * 2] <= from &&
      list[index * 2 + 1] >= to
    );
  }

  /**
   * Whether some clock of `client` in `[from, to)` is in these runs and
   * not in `except`'s.
   */
  anyOutside(
    client: number,
    from: number,
    to: number,
    except: ClockRuns,
  ): boolean {
    const list = this.list(client);
    if (!list) return false;
    for (
      let index = this.firstEndingAfter(list, from);
      index * 2 < list.length && list[index * 2] < to;
      index++
    ) {
      const start = Math.max(list[index * 2], from);
      const end = Math.min(list[index * 2 + 1], to);
      if (!except.covers(client, start, end)) return true;
    }
    return false;
  }

  /** The first and last clock of `client`'s runs, or null without any. */
  bounds(client: number): [number, number] | null {
    const list = this.list(client);
    return list ? [list[0], list[list.length - 1]] : null;
  }
}

function merge(flat: number[]): number[] {
  const pairs: [number, number][] = [];
  for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
  pairs.sort((a, b) => a[0] - b[0]);
  const merged: number[] = [];
  for (const [from, to] of pairs) {
    const last = merged.length - 1;
    if (last > 0 && from <= merged[last])
      merged[last] = Math.max(merged[last], to);
    else merged.push(from, to);
  }
  return merged;
}

/** The clocks a delete set deletes, per client. */
export function deletedRuns(ds: UpdateDeleteSet): ClockRuns {
  const runs = new ClockRuns();
  for (const [client, ranges] of ds.clients)
    for (const { clock, len } of ranges) runs.add(client, clock, clock + len);
  return runs;
}

/** The clocks of `structs`, per client (Skips are not written). */
function writtenRuns(structs: Iterable<UpdateStructs[number]>): ClockRuns {
  const runs = new ClockRuns();
  for (const struct of structs)
    if (!(struct instanceof Y.Skip))
      runs.add(
        struct.id.client,
        struct.id.clock,
        struct.id.clock + struct.length,
      );
  return runs;
}

/**
 * Whether `item` would be a map entry no honest client writes, or point
 * into one. `keys` resolves its key and its right origin's key, the
 * server's state for its client is `serverState`, and `deleted` holds the
 * clocks the delete set applied with it deletes. A key that isn't known
 * yet is never forged: the item is checked when it is released.
 */
export function isForgedMapEntry(
  item: Y.Item,
  keys: MapKeyResolver,
  serverState: number,
  deleted: ClockRuns,
): boolean {
  // A partly duplicate item: Yjs integrates the part past the server's
  // state, and skips a whole duplicate.
  const from = Math.max(item.id.clock, serverState);
  const to = item.id.clock + item.length;
  if (to <= from) return false;
  if (item.rightOrigin && typeof keys.keyAt(item.rightOrigin) === "string")
    return true;
  if (typeof keys.keyOf(item) !== "string") return false;
  if (item.rightOrigin !== null) return true;
  return (
    to - from > 1 &&
    !(item.content instanceof Y.ContentDeleted) &&
    !deleted.covers(item.id.client, from, to)
  );
}

/** What {@link checkMapEntries} found. */
export type MapEntryCheck = {
  /** An item the update writes is a forged map entry: refuse the update. */
  forged: boolean;
  /**
   * Pending structs the update releases as forged map entries, per client:
   * the end of the clocks to collect (see {@link collectPendingEntries}).
   */
  collect: Map<number, number>;
  /**
   * Clients whose pending structs to drop instead, because collecting would
   * cover clocks the update writes (see {@link dropPendingClients}).
   */
  drop: Set<number>;
};

const nothingFound = (): MapEntryCheck => ({
  forged: false,
  collect: new Map(),
  drop: new Set(),
});
const forged = (): MapEntryCheck => ({ ...nothingFound(), forged: true });

/** Whether integrating the update would let Yjs retry its pending structs. */
function releasesPending(
  document: Y.Doc,
  integrableEnd: (client: number) => number,
): boolean {
  const pending = document.store.pendingStructs;
  if (!pending) return false;
  for (const [client, clock] of pending.missing)
    if (integrableEnd(client) > clock) return true;
  return false;
}

/**
 * Checks the map entries an update writes, and those it releases from the
 * server's pending structs. Only an update that releases pending structs
 * pays for decoding them, as Yjs does when it retries them. `own` is the
 * update's own lookup (`createUpdateLookup`). Linear in the update and the
 * pending structs, apart from binary searches.
 */
export function checkMapEntries(
  update: Uint8Array,
  decoded: { structs: UpdateStructs; ds: UpdateDeleteSet },
  document: Y.Doc | undefined,
  own: UpdateLookup,
): MapEntryCheck {
  let { structs, ds } = decoded;
  let lookup = own;
  const pending = document?.store.pendingStructs;
  /** The clocks the server holds pending: the update's copies re-send them. */
  const held = new ClockRuns();
  if (document && pending && releasesPending(document, own.integrableEnd)) {
    // Yjs merges the update into its pending structs the same way. Should
    // that ever throw, the update's own items are still checked.
    try {
      const parts = [update, Y.convertUpdateFormatV2ToV1(pending.update)];
      const { pendingDs } = document.store;
      if (pendingDs) parts.push(Y.convertUpdateFormatV2ToV1(pendingDs));
      const merged = Y.decodeUpdate(Y.mergeUpdates(parts));
      lookup = createUpdateLookup(merged.structs, document);
      ({ structs, ds } = merged);
      for (const list of pendingByClient(document)?.values() ?? [])
        for (const struct of list)
          held.add(
            struct.id.client,
            struct.id.clock,
            struct.id.clock + struct.length,
          );
    } catch (error) {
      console.error("[hocus] pending map entry check failed", error);
    }
  }
  const written = writtenRuns(decoded.structs);
  /** Whether the update writes a clock of `client` in `[from, to)` itself. */
  const writes = (client: number, from: number, to: number) =>
    written.anyOutside(client, from, to, held);
  const deleted = deletedRuns(ds);
  const keys = createMapKeyResolver(document, lookup);
  const collect = new Map<number, number>();
  for (const item of structs) {
    if (!(item instanceof Y.Item)) continue;
    const { client, clock } = item.id;
    const state = lookup.serverState(client);
    if (!isForgedMapEntry(item, keys, state, deleted)) continue;
    if (writes(client, clock, clock + item.length)) return forged();
    // A released pending struct, integrated by this update.
    if (lookup.findInUpdate(item.id) === item)
      collect.set(
        client,
        Math.max(collect.get(client) ?? 0, clock + item.length),
      );
  }
  if (collect.size === 0) return nothingFound();
  // Collecting starts at the client's state (a gap would keep the GC
  // pending): clocks the update writes there would be dropped with it.
  const drop = new Set<number>();
  for (const [client, end] of collect) {
    if (!writes(client, own.serverState(client), end)) continue;
    // The sender's own clocks below a struct planted on its next ones:
    // drop the planted client's pending structs, so those clocks land.
    // That needs every clock the update writes for the client below them;
    // a copy of a planted struct comes only from a client that synced
    // the server's pending structs, which no client is sent any more.
    const writtenBounds = written.bounds(client);
    const heldBounds = held.bounds(client);
    if (!writtenBounds || !heldBounds || writtenBounds[1] > heldBounds[0])
      return forged();
    collect.delete(client);
    drop.add(client);
  }
  return { forged: false, collect, drop };
}

/** Transaction origin of {@link collectPendingEntries}. */
export const MAP_ENTRY_COLLECT_ORIGIN = "map-entry-collect";

/**
 * Collects pending structs before the update that releases them is
 * applied: a GC from each client's state to the end in `collect`
 * integrates at once, so Yjs skips the pending copies (and any copy the
 * update carries) as duplicates and discards whatever hangs off them.
 * Clocks of the same client below a forged struct are collected with it:
 * they are the forger's, and a gap would keep the GC pending. Returns the
 * clocks collected.
 */
export function collectPendingEntries(
  document: Y.Doc,
  collect: ReadonlyMap<number, number>,
): number {
  const runs: [number, number, number][] = [];
  for (const [client, end] of collect) {
    const state = Y.getState(document.store, client);
    if (end > state) runs.push([client, state, end - state]);
  }
  if (runs.length === 0) return 0;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, runs.length);
  for (const [client, clock, length] of runs) {
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, clock);
    encoding.writeUint8(encoder, 0); // a GC struct
    encoding.writeVarUint(encoder, length);
  }
  encoding.writeVarUint(encoder, 0); // an empty delete set
  Y.applyUpdate(
    document,
    encoding.toUint8Array(encoder),
    MAP_ENTRY_COLLECT_ORIGIN,
  );
  return runs.reduce((sum, [, , length]) => sum + length, 0);
}

/**
 * Drops every pending struct of `clients` from the server's document
 * before the update is applied, so the update's own clocks for those
 * clients land and their next clocks stay free for their writer. Nobody
 * else holds the dropped structs: sync step 2 leaves pending structs out.
 * Returns the clocks dropped.
 */
export function dropPendingClients(
  document: Y.Doc,
  clients: ReadonlySet<number>,
): number {
  const { store } = document;
  const pending = store.pendingStructs;
  if (!pending || clients.size === 0) return 0;
  let dropped = 0;
  for (const client of clients)
    for (const struct of pendingByClient(document)?.get(client) ?? [])
      dropped += struct.length;
  // A state vector past every clock: the diff keeps none of theirs.
  const past = new Map<number, number>();
  for (const client of clients) past.set(client, Number.MAX_SAFE_INTEGER);
  const update = Y.diffUpdateV2(pending.update, Y.encodeStateVector(past));
  store.pendingStructs =
    Y.parseUpdateMetaV2(update).to.size === 0
      ? null
      : // `missing` only says when to retry: a stale entry costs a retry.
        { missing: pending.missing, update };
  return dropped;
}
