import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { markGuardCollected } from "@/lib/security/collected-plants";
import { markPendingRewritten } from "@/lib/security/sync-step2-pending";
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
 * client id, above that person's own pending structs), so only its own
 * clocks are taken out, before the update is applied:
 * - the update writes for its client (its sender most likely holds the id
 *   the forger took): that client's pending structs are cut at the entry,
 *   so the honest ones below it land and the sender's next clocks stay
 *   free;
 * - nobody re-sends it: it becomes a GC of the same clocks inside the
 *   pending structs, which Yjs keeps out of every chain once released;
 * - the update carries a copy (a client that held the struct pending
 *   re-sends it): a GC applied first, which must start at the client's
 *   state, so the overlap check's match and the GC make both duplicates.
 *   When clocks below it are pending or written by the update, that GC
 *   would take them too, so the update is refused: only a device copy
 *   synced while sync step 2 still sent pending structs can do that.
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

  /** Whether some clock of `client` in `[from, to)` is in these runs. */
  overlaps(client: number, from: number, to: number): boolean {
    const list = this.list(client);
    if (!list) return false;
    const index = this.firstEndingAfter(list, from);
    return index * 2 < list.length && list[index * 2] < to;
  }

  isEmpty(): boolean {
    return this.runs.size === 0;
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
   * Released pending structs whose copy the update carries, per client: the
   * end of a GC from the client's state, applied before the update
   * ({@link collectPendingEntries}).
   */
  collect: Map<number, number>;
  /**
   * Released pending structs of a client the update writes for, per
   * client: the clock its pending structs are cut from
   * ({@link rewritePendingStructs}).
   */
  cut: Map<number, number>;
  /**
   * Released pending structs nobody re-sends: their own clocks, turned into
   * GCs inside the pending structs ({@link rewritePendingStructs}).
   */
  replace: ClockRuns;
};

/** Nothing found: an empty {@link MapEntryCheck}. */
export const noMapEntries = (): MapEntryCheck => ({
  forged: false,
  collect: new Map(),
  cut: new Map(),
  replace: new ClockRuns(),
});
const forged = (): MapEntryCheck => ({ ...noMapEntries(), forged: true });

/** Whether {@link checkMapEntries} found pending structs to deal with. */
export const hasPendingEntries = (check: MapEntryCheck): boolean =>
  check.collect.size > 0 || check.cut.size > 0 || !check.replace.isEmpty();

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

/** A client's released forged entries, in {@link checkMapEntries}. */
type Released = {
  /** The first clock past the server's state. */
  from: number;
  end: number;
  /** The update carries a copy of one of them. */
  copied: boolean;
  /** Each entry's clocks past the server's state. */
  runs: [number, number][];
};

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
  const released = new Map<number, Released>();
  for (const item of structs) {
    if (!(item instanceof Y.Item)) continue;
    const { client, clock } = item.id;
    const state = lookup.serverState(client);
    if (!isForgedMapEntry(item, keys, state, deleted)) continue;
    if (writes(client, clock, clock + item.length)) return forged();
    // Otherwise a released pending struct, integrated by this update.
    if (lookup.findInUpdate(item.id) !== item) continue;
    const from = Math.max(clock, state);
    const to = clock + item.length;
    const entry = released.get(client) ?? {
      from,
      end: to,
      copied: false,
      runs: [],
    };
    entry.from = Math.min(entry.from, from);
    entry.end = Math.max(entry.end, to);
    entry.copied ||= written.overlaps(client, from, to);
    entry.runs.push([from, to]);
    released.set(client, entry);
  }
  if (released.size === 0) return noMapEntries();
  // Only the forged structs' own clocks go: clocks below them can be the
  // honest pending structs of the client whose id the forger took.
  const found = noMapEntries();
  for (const [client, { from, end, copied, runs }] of released) {
    const state = own.serverState(client);
    if (copied) {
      // A copy (from a client that synced the server's pending structs,
      // which no client is sent any more) integrates before the pending
      // structs: only a GC applied first stops it, and that GC starts at
      // the client's state. Clocks below the entry or the update's own
      // clocks would be collected with it, so that update is refused.
      if (from > state || writes(client, state, end)) return forged();
      found.collect.set(client, end);
    } else if (written.bounds(client)) {
      // The update writes for the client, so its sender most likely holds
      // that id (the forger took it): cut its pending structs at the
      // entry, so the clocks below land and its next clocks stay free.
      found.cut.set(client, from);
    } else {
      // Someone else released it: a GC of its clocks, in the pending
      // structs, integrates after the clocks below it.
      for (const [start, to] of runs) found.replace.add(client, start, to);
    }
  }
  return found;
}

/** Transaction origin of {@link collectPendingEntries}. */
export const MAP_ENTRY_COLLECT_ORIGIN = "map-entry-collect";

/**
 * Collects pending structs before the update that releases them is
 * applied: a GC from each client's state to the end in `collect`
 * integrates at once, so Yjs skips the pending copies and the copy the
 * update carries as duplicates and discards whatever hangs off them.
 * {@link checkMapEntries} asks for it only when the entries start at the
 * client's state. Returns the clocks collected.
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
  markPendingRewritten(document);
  for (const [client, clock, length] of runs)
    markGuardCollected(document, client, clock, clock + length);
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

type PendingStruct = Y.Item | Y.GC | Y.Skip;

/**
 * Rewrites the server's pending structs before the update that releases
 * them is applied, touching no other clock:
 * - `cut`: a client's pending structs from that clock on are dropped, so
 *   the update's own clocks for it land and its next clocks stay free for
 *   its writer. Nobody else holds them: sync step 2 leaves pending structs
 *   out;
 * - `replace`: a pending struct in these runs becomes a GC of the same
 *   clocks. It integrates when the update releases it, after the honest
 *   structs below it, and Yjs discards whatever hangs off it; the server
 *   broadcasts the GC, so a copy synced before sync step 2 left pending
 *   structs out converges too.
 *
 * Returns the clocks dropped and collected.
 */
export function rewritePendingStructs(
  document: Y.Doc,
  cut: ReadonlyMap<number, number>,
  replace: ClockRuns,
): { dropped: number; collected: number } {
  const { store } = document;
  const pending = store.pendingStructs;
  const result = { dropped: 0, collected: 0 };
  if (!pending || (cut.size === 0 && replace.isEmpty())) return result;
  const kept = new Map<number, PendingStruct[]>();
  for (const struct of Y.decodeUpdateV2(pending.update).structs) {
    const { client, clock } = struct.id;
    const end = clock + struct.length;
    const from = cut.get(client);
    if (from !== undefined && end > from) {
      // Only the entry itself can start below the cut (its first clocks
      // are already integrated), so nothing kept is split.
      if (!(struct instanceof Y.Skip))
        result.dropped += end - Math.max(clock, from);
      continue;
    }
    let next: PendingStruct = struct;
    if (struct instanceof Y.Item && replace.overlaps(client, clock, end)) {
      next = new Y.GC(struct.id, struct.length);
      markGuardCollected(document, client, clock, end);
      result.collected += struct.length;
    }
    const list = kept.get(client) ?? [];
    list.push(next);
    kept.set(client, list);
  }
  for (const [client, list] of kept) {
    while (list.at(-1) instanceof Y.Skip) list.pop();
    if (list.length === 0) kept.delete(client);
  }
  markPendingRewritten(document);
  // `missing` only says when to retry: a stale entry costs a retry.
  store.pendingStructs =
    kept.size === 0
      ? null
      : { missing: pending.missing, update: encodePending(kept) };
  return result;
}

/**
 * Pending structs in Yjs's V2 encoding, as `integrateStructs` writes them:
 * per client, contiguous structs (Skips fill gaps), then no deletes
 * (pending structs never carry any; `pendingDs` holds those).
 */
function encodePending(byClient: ReadonlyMap<number, PendingStruct[]>) {
  const encoder = new Y.UpdateEncoderV2();
  encoding.writeVarUint(encoder.restEncoder, byClient.size);
  for (const [client, list] of byClient) {
    encoding.writeVarUint(encoder.restEncoder, list.length);
    encoder.writeClient(client);
    encoding.writeVarUint(encoder.restEncoder, list[0].id.clock);
    for (const struct of list) struct.write(encoder, 0);
  }
  encoding.writeVarUint(encoder.restEncoder, 0);
  return encoder.toUint8Array();
}
