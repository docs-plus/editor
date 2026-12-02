import * as encoding from "lib0/encoding";
import * as Y from "yjs";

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
 * update would release it instead: an item of the update itself is
 * refused, and a pending struct the update releases (which the sender may
 * not have written: an attacker can anchor one on another person's next
 * clock) is collected before the update is applied. A collected struct
 * becomes a GC, which Yjs keeps out of every chain, so the live document,
 * the stored state and every client (a client holding the struct pending
 * from its sync step 2 skips it too) agree.
 */

/** Whether `ds` deletes every clock of `client` in `[from, to)`. */
export function deletesWholly(
  ds: UpdateDeleteSet,
  client: number,
  from: number,
  to: number,
): boolean {
  const ranges = [...(ds.clients.get(client) ?? [])].sort(
    (a, b) => a.clock - b.clock,
  );
  let covered = from;
  for (const { clock, len } of ranges) {
    if (clock > covered) break;
    covered = Math.max(covered, clock + len);
    if (covered >= to) return true;
  }
  return covered >= to;
}

/**
 * Whether `item` would be a map entry no honest client writes, or point
 * into one. `keys` resolves its key and its right origin's key, the
 * server's state for its client is `serverState`, and `ds` is the delete
 * set applied with it. A key that isn't known yet is never forged: the
 * item is checked when it is released.
 */
export function isForgedMapEntry(
  item: Y.Item,
  keys: MapKeyResolver,
  serverState: number,
  ds: UpdateDeleteSet,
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
    !deletesWholly(ds, item.id.client, from, to)
  );
}

/** What {@link checkMapEntries} found. */
export type MapEntryCheck = {
  /** An item of the update is a forged map entry: refuse the update. */
  forged: boolean;
  /**
   * Pending structs the update releases as forged map entries, per client:
   * the end of the clocks to collect (see {@link collectPendingEntries}).
   */
  collect: Map<number, number>;
};

const NOTHING_FOUND: MapEntryCheck = { forged: false, collect: new Map() };
const FORGED: MapEntryCheck = { forged: true, collect: new Map() };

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
 * Whether the update's own structs (not its Skips) write any clock of
 * `client` in `[from, to)`. A decoded block runs in clock order.
 */
function createWrittenCheck(
  structs: UpdateStructs,
): (client: number, from: number, to: number) => boolean {
  const runs = new Map<number, [number, number][]>();
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue;
    const list = runs.get(struct.id.client) ?? [];
    list.push([struct.id.clock, struct.id.clock + struct.length]);
    runs.set(struct.id.client, list);
  }
  return (client, from, to) => {
    const list = runs.get(client);
    if (!list) return false;
    let low = 0;
    let high = list.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const [start, end] = list[middle];
      if (end <= from) low = middle + 1;
      else if (start >= to) high = middle - 1;
      else return true;
    }
    return false;
  };
}

/**
 * Checks the map entries an update writes, and those it releases from the
 * server's pending structs. Only an update that releases pending structs
 * pays for decoding them, as Yjs does when it retries them. `lookup` is the
 * update's own (`createUpdateLookup`).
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
    } catch (error) {
      console.error("[hocus] pending map entry check failed", error);
    }
  }
  const writes = createWrittenCheck(decoded.structs);
  const keys = createMapKeyResolver(document, lookup);
  const collect = new Map<number, number>();
  for (const item of structs) {
    if (!(item instanceof Y.Item)) continue;
    const { client, clock } = item.id;
    const state = lookup.serverState(client);
    if (!isForgedMapEntry(item, keys, state, ds)) continue;
    if (writes(client, clock, clock + item.length)) return FORGED;
    // A released pending struct, integrated by this update.
    if (lookup.findInUpdate(item.id) === item)
      collect.set(
        client,
        Math.max(collect.get(client) ?? 0, clock + item.length),
      );
  }
  if (collect.size === 0) return NOTHING_FOUND;
  // Collecting starts at the client's state: clocks the update writes
  // there would be dropped with it. Only a struct forged at another
  // person's next clocks gets here, so the update is refused instead.
  for (const [client, end] of collect)
    if (writes(client, own.serverState(client), end)) return FORGED;
  return { forged: false, collect };
}

/** Transaction origin of {@link collectPendingEntries}. */
export const MAP_ENTRY_COLLECT_ORIGIN = "map-entry-collect";

/**
 * Collects pending structs before the update that releases them is
 * applied: a GC from each client's state to the end in `collect`
 * integrates at once, so Yjs (here and on every client) skips the pending
 * copies as duplicates and discards whatever hangs off them. Clocks of the
 * same client below a forged struct are collected with it: they are the
 * forger's, and a gap would keep the GC pending. Returns the clocks
 * collected.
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
