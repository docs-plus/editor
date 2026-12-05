import * as Y from "yjs";

import {
  anchoredOnCollected,
  isGuardCollected,
  placement,
} from "@/lib/security/collected-plants";
import {
  anchorAt,
  encodedParent,
  firstContentDifference,
  integratedParent,
  isCollected,
  sameAnchor,
  sameContent,
} from "@/lib/sync/struct-agreement";

/**
 * Overlap between an incoming update and what the server already holds for
 * the same client: its integrated structs and the structs Yjs keeps pending
 * (`store.pendingStructs`, waiting for an id from another client).
 *
 * Yjs settles an overlap by slicing, never by comparing: `integrate(offset)`
 * keeps the incoming item's own parent next to the server's struct at the
 * cut, and `mergeUpdates` (which `encodeStateAsUpdate` runs over the pending
 * structs, so every fresh client's sync step 2 and every store) re-anchors
 * the slice it cuts after the clock before the cut, dropping its parent.
 * Two structs a client wrote at the same clocks with different placements
 * therefore put content where neither was checked: an attacker's item,
 * pending forever on a parent nobody sends, lands at another person's map
 * key or as loose text in the editor fragment for fresh clients only, while
 * the live document stays clean.
 *
 * An honest client never writes one clock twice. Its re-sends (a
 * reconnect while the server holds its update pending, a race between a
 * live update and sync step 2, merged offline updates) repeat the same item
 * chain, perhaps cut at other clocks, and content it deleted since may come
 * back as deleted content. So an overlap with integrated structs is
 * allowed when both sides place every shared clock the same way and, where
 * both still hold it, hold the same content there
 * (`lib/sync/struct-agreement.ts`).
 *
 * Client ids aren't authenticated, so the first writer of a clock wins
 * (#414), and which one of two copies is forged can't be told:
 * - Against pending structs, the update wins unless it repeats them
 *   exactly: {@link pendingOverlapCuts} names the pending structs to cut
 *   before it is applied. Nobody else holds them (sync step 2 leaves
 *   pending structs out), and an honest owner re-sends its own, with their
 *   deletes, until they land. A struct planted at someone's next clock
 *   with their predicted anchor and deleted content agrees with anything
 *   they type there, so agreeing isn't enough to stay (#413).
 * - Against an integrated struct, the update is refused with
 *   `update_overlap`, which clients retry a few times with backoff: a
 *   fresh sync step 2 diffs against the server's new state vector, so an
 *   honest client recovers in one reconnect, and an attacker looping runs
 *   out of tries. A `placement` or `content` conflict
 *   ({@link OverlapConflict}) means someone else wrote that clock first;
 *   the server tells the sender where, and the client re-issues its clocks
 *   from there under a fresh client id (`lib/sync/overlap-recovery.ts`).
 *   So does a `gc` conflict: someone wrote the sender's clocks as
 *   collected first (#421, `collected-plants.ts`).
 */

type Raw = Y.Item | Y.GC;

/** Where an update first rewrites clocks the server holds, and how. */
export type OverlapConflict = {
  client: number;
  /** The first clock the update rewrites. */
  clock: number;
  /**
   * - `placement`: the server integrated this clock with another
   *   placement. Honest replicas never disagree on a placement, so someone
   *   else wrote it first (a squatter, #414): the sender's clocks from here
   *   on are not on the server.
   * - `content`: the same, with the same placement and other content. Only
   *   compared where both still hold it: a delete collects it.
   * - `collected`: the update runs past a clock the server collected. An
   *   honest re-send racing a concurrent delete lands here too.
   * - `pending`: against the structs Yjs holds pending. The guard cuts
   *   those first ({@link pendingOverlapCuts}), so it sees this only as a
   *   backstop.
   * - `gc`: the server holds the clock collected (not by the guard), and
   *   this update puts it in a type that is live on the server, or writes
   *   new clocks anchored on its own client's last clocks, collected:
   *   someone else may have written them first (#421,
   *   `collected-plants.ts`). Checked before `collected`, which an honest
   *   re-send can meet. Typing on after a reconnect in a paragraph someone
   *   deleted meanwhile meets it too, and converges once the sender
   *   re-issues.
   */
  kind: "placement" | "content" | "collected" | "pending" | "gc";
};

/** Decoded pending structs, per pending update. */
const pendingCache = new WeakMap<Uint8Array, Map<number, Raw[]>>();

/**
 * The server's pending structs per client, in clock order (no Skips), or
 * null without any. Decoded once per pending update.
 */
export function pendingByClient(
  document: Y.Doc,
): ReadonlyMap<number, readonly Raw[]> | null {
  const pending = document.store.pendingStructs;
  if (!pending) return null;
  let byClient = pendingCache.get(pending.update);
  if (!byClient) {
    byClient = new Map();
    // Yjs keeps pending structs in the V2 encoding.
    for (const struct of Y.decodeUpdateV2(pending.update).structs) {
      if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
      const list = byClient.get(struct.id.client) ?? [];
      list.push(struct);
      byClient.set(struct.id.client, list);
    }
    pendingCache.set(pending.update, byClient);
  }
  return byClient;
}

/** The ids an item references, as encoded. */
const referencedIds = (item: Y.Item): Y.ID[] =>
  [item.origin, item.rightOrigin, item.parent].filter(
    (id): id is Y.ID => id instanceof Y.ID,
  );

/** Every id `item` references is below its client's state on the server. */
const referencesHeld = (item: Y.Item, document: Y.Doc) =>
  referencedIds(item).every(
    (id) => id.clock < Y.getState(document.store, id.client),
  );

/** Where `incoming` first disagrees with the server's integrated structs. */
function integratedConflict(
  incoming: Y.Item,
  document: Y.Doc,
  state: number,
): OverlapConflict | null {
  const { client, clock } = incoming.id;
  const end = clock + incoming.length;
  const structs = document.store.clients.get(client);
  if (!structs) return null;
  const shared = Math.min(end, state);
  for (
    let index = Y.findIndexSS(structs, clock);
    index < structs.length;
    index++
  ) {
    const server = structs[index];
    if (server.id.clock >= shared) break;
    const at = Math.max(clock, server.id.clock);
    // Collected: no anchor to compare. A full repeat whose every id is
    // held passes: Yjs never holds it pending and skips it. Anything else
    // could wait pending while `mergeUpdates` drops the covered part for
    // fresh clients, or integrate its remainder next to a collected
    // struct. An honest client re-sending past clocks a concurrent delete
    // collected lands here too; its retry (`update_overlap`) diffs against
    // the server's new state vector and no longer overlaps.
    if (!(server instanceof Y.Item)) {
      // Yjs collects an item only once its parent is deleted: placed in
      // a live type, it was planted (#421), unless the guard collected it.
      if (
        !isGuardCollected(document, client, at) &&
        placement(incoming, document) === "live"
      )
        return { client, clock: at, kind: "gc" };
      if (end <= state && referencesHeld(incoming, document)) continue;
      return { client, clock: at, kind: "collected" };
    }
    if (
      !sameAnchor(
        anchorAt(incoming, at, encodedParent(incoming)),
        anchorAt(server, at, integratedParent(server)),
      )
    )
      return { client, clock: at, kind: "placement" };
    if (isCollected(incoming) || isCollected(server)) continue;
    const differs = firstContentDifference(
      incoming,
      server,
      at,
      Math.min(shared, server.id.clock + server.length),
    );
    if (differs !== null) return { client, clock: differs, kind: "content" };
  }
  return null;
}

/** Index of the first of `pending` (in clock order) that ends after `clock`. */
export function firstEndingAfter(
  pending: readonly Raw[],
  clock: number,
): number {
  let low = 0;
  let high = pending.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const held = pending[middle];
    if (held.id.clock + held.length <= clock) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The first of the structs Yjs holds pending for `incoming`'s client (in
 * clock order) that `incoming` disagrees with, or null: only those it
 * overlaps are visited, so a frame of many structs over many pending ones
 * stays linear. `exact`: deleted content matches only deleted content.
 */
function pendingConflict(
  incoming: Raw,
  pending: readonly Raw[],
  exact = false,
): Raw | null {
  const { clock } = incoming.id;
  const end = clock + incoming.length;
  for (
    let index = firstEndingAfter(pending, clock);
    index < pending.length && pending[index].id.clock < end;
    index++
  ) {
    const held = pending[index];
    const from = Math.max(clock, held.id.clock);
    const to = Math.min(end, held.id.clock + held.length);
    // Collected against pending conflicts too (a restart that lost
    // updates, then one client re-sends a run another collected): letting
    // both through breaks what fresh clients see.
    if (incoming instanceof Y.GC || held instanceof Y.GC) {
      if (incoming instanceof Y.GC && held instanceof Y.GC) continue;
      return held;
    }
    if (
      !sameAnchor(
        anchorAt(incoming, from, encodedParent(incoming)),
        anchorAt(held, from, encodedParent(held)),
      ) ||
      !(exact
        ? sameExactContent(incoming, held, from, to)
        : sameContent(incoming, held, from, to))
    )
      return held;
  }
  return null;
}

/** Live content alike, or both collected. */
function sameExactContent(a: Y.Item, b: Y.Item, from: number, to: number) {
  if (isCollected(a) || isCollected(b)) return isCollected(a) && isCollected(b);
  return firstContentDifference(a, b, from, to) === null;
}

/**
 * Where a decoded update first rewrites clocks the server already holds,
 * integrated or pending, with another placement or content, or null.
 * Costs a state lookup per struct; the pending structs
 * are decoded only while some are held, once per change.
 */
export function findConflictingOverlap(
  structs: readonly unknown[],
  document: Y.Doc,
  writer: object | null = null,
): OverlapConflict | null {
  const pending = pendingByClient(document);
  for (const struct of structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    const state = Y.getState(document.store, client);
    if (clock < state && struct instanceof Y.Item) {
      const conflict = integratedConflict(struct, document, state);
      if (conflict) return conflict;
    }
    if (struct instanceof Y.Item) {
      const planted = anchoredOnCollected(struct, document, writer);
      if (planted !== null) return { client, clock: planted, kind: "gc" };
    }
    const held = pending?.get(client);
    const conflict = held && pendingConflict(struct, held);
    if (conflict)
      return {
        client,
        clock: Math.max(clock, conflict.id.clock),
        kind: "pending",
      };
  }
  return null;
}

/** Whether {@link findConflictingOverlap} finds a conflict. */
export function hasConflictingOverlap(
  structs: readonly unknown[],
  document: Y.Doc,
  writer: object | null = null,
): boolean {
  return findConflictingOverlap(structs, document, writer) !== null;
}

/**
 * Per client, the clock from which the server's pending structs must be
 * cut before a decoded update is applied: the start of the first pending
 * struct it overlaps without repeating it exactly (`rewritePendingStructs`
 * cuts whole structs, and everything after them). `conflict` says whether
 * one also disagreed under the lenient rule. Empty without pending
 * structs, or when every overlap repeats them.
 *
 * Why the update wins (#413, #414): an attacker who reads a person's
 * client id and next clock can plant a struct there that waits pending
 * forever on a parent nobody sends. One that disagrees with the person's
 * write would get it refused; one that agrees but for its deleted content
 * (their predicted anchor) would keep a delete over that clock pending,
 * and Yjs, merging pending updates, may keep its deleted content over
 * theirs. The update can't be both checked and let through next to the
 * pending struct (see the file comment), so the pending one goes, with
 * the deletes over it. Nobody else holds it, and an honest owner whose
 * pending structs are cut this way re-sends them, deletes and all, from
 * its device copy; if the attacker's copy integrated meanwhile, that
 * re-send is a `placement` or `content` conflict, which the owner recovers
 * from under a fresh client id.
 *
 * An exact repeat stays: a device copy synced before sync step 2 left
 * pending structs out (#399) relays them, and cut, they would be checked
 * as its own writes. Deletes over what an update writes go anyway
 * ({@link writtenRuns}, `pending-deletes.ts`).
 */
export function pendingOverlapCuts(
  structs: readonly unknown[],
  document: Y.Doc,
): { cuts: Map<number, number>; conflict: boolean } {
  const cuts = new Map<number, number>();
  let conflict = false;
  const pending = pendingByClient(document);
  if (!pending) return { cuts, conflict };
  for (const struct of structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    const held = pending.get(struct.id.client);
    const cut = held && pendingConflict(struct, held, true);
    if (!cut) continue;
    conflict ||= pendingConflict(struct, held) !== null;
    const { client } = struct.id;
    const from = cuts.get(client);
    if (from === undefined || cut.id.clock < from)
      cuts.set(client, cut.id.clock);
  }
  return { cuts, conflict };
}

/**
 * Per client, the clock runs `[from, to)` a decoded update's structs write:
 * one per client unless it skips clocks.
 */
export function writtenRuns(
  structs: readonly unknown[],
): Map<number, [from: number, to: number][]> {
  const runs = new Map<number, [number, number][]>();
  for (const struct of structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    const list = runs.get(client) ?? [];
    const last = list.at(-1);
    if (last && last[1] === clock) last[1] = clock + struct.length;
    else list.push([clock, clock + struct.length]);
    runs.set(client, list);
  }
  return runs;
}
