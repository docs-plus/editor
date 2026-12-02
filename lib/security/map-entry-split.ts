import * as Y from "yjs";

/**
 * Keeps a split map entry from wedging the document.
 *
 * A map key (a `Y.Map` entry or an element attribute) is a chain of items:
 * the rightmost is the value and every item to its left is deleted. Yjs
 * keeps that true on insert (a new value deletes its left neighbour, and an
 * item inserted with a right neighbour is deleted), but not on a split. An
 * honest client writes every entry as one item of length 1, so it never
 * splits a live entry. A forged entry of length 2 can be split, by deleting
 * one half or by an item anchored inside it. The left half then stays live
 * with a right neighbour.
 *
 * Once the entry's parent type is deleted, Yjs collects the type and calls
 * `gc` on every item of each key's chain, and `gc` throws on a live one. The
 * throw happens in transaction cleanup, after the update has been
 * integrated, and it leaves the transaction queued, so Yjs never runs
 * cleanup again. From then on the document emits no updates: nothing is
 * broadcast or stored for anyone until it unloads (#378 fuzz). Clients that
 * receive the split would wedge the same way.
 *
 * The repair runs at the end of every transaction, before collection and
 * before the update is encoded. It deletes a live item left of a split half
 * in the same transaction, so the broadcast carries the delete and every
 * client converges. A fresh client loading the stored halves gets the same
 * result, because its right half integrates as the value and deletes the
 * left one. The cost is linear in the transaction's split halves: each item
 * is walked at most once, however many halves a forged update stacks on one
 * key (a quadratic walk let one frame block Hocus for every document, #398
 * review), and each client's delete set is re-sorted once.
 *
 * Since #399 the guard refuses an update writing an entry of more than one
 * live value and collects or drops one released from pending
 * (`map-entry-shape.ts`), so no new splittable entry gets in. The repair
 * stays for documents stored before that: the guard checks only incoming
 * updates, and a delete-only update or a value set after a stored entry's
 * first value still splits one.
 */

/**
 * Re-sorts and merges `client`'s delete set after deletes made in cleanup:
 * cleanup sorted it before this hook, and the V2 encoder writes clocks as
 * differences, so it must be sorted again.
 */
function resortDeleteSet(transaction: Y.Transaction, client: number): void {
  const list = transaction.deleteSet.clients.get(client);
  if (!list || list.length < 2) return;
  list.sort((a, b) => a.clock - b.clock);
  const DeleteItem = list[0].constructor as new (
    clock: number,
    len: number,
  ) => NonNullable<typeof list>[number];
  let last = 0;
  for (let i = 1; i < list.length; i++) {
    const left = list[last];
    const right = list[i];
    if (left.clock + left.len >= right.clock) {
      list[last] = new DeleteItem(
        left.clock,
        Math.max(left.len, right.clock + right.len - left.clock),
      );
    } else {
      last += 1;
      list[last] = right;
    }
  }
  list.length = last + 1;
}

/** Whether `item` was written in `transaction` (and not before it). */
const writtenIn = (item: Y.Item, transaction: Y.Transaction) =>
  item.id.clock >= (transaction.beforeState.get(item.id.client) ?? 0);

/**
 * Deletes the live items left of split map entries in `transaction`.
 * Returns how many were deleted.
 */
export function repairSplitMapEntries(transaction: Y.Transaction): number {
  const walked = new Set<Y.Item>();
  const live: Y.Item[] = [];
  for (const half of transaction._mergeStructs) {
    if (!(half instanceof Y.Item) || half.parentSub === null) continue;
    // Items inserted after the split sit between the halves, deleted. Past
    // an older deleted item the chain was already sound, and past an item
    // an earlier half walked the rest of the chain is already handled.
    for (let item = half.left; item !== null; item = item.left) {
      if (walked.has(item)) break;
      walked.add(item);
      if (!item.deleted) {
        live.push(item);
        break;
      }
      if (!writtenIn(item, transaction)) break;
    }
  }
  const clients = new Set<number>();
  for (const item of live) {
    item.delete(transaction);
    clients.add(item.id.client);
  }
  for (const client of clients) resortDeleteSet(transaction, client);
  return live.length;
}

/**
 * Runs {@link repairSplitMapEntries} at the end of every transaction on
 * `doc`. `onRepaired` gets the count and the transaction's origin.
 */
export function watchMapEntrySplits(
  doc: Y.Doc,
  onRepaired: (removed: number, origin: unknown) => void,
): () => void {
  const repair = (transaction: Y.Transaction) => {
    // Never throw inside Yjs cleanup: the sender's apply would fail. The
    // `_mergeStructs` read is inside the try too, in case Yjs renames it.
    try {
      if (transaction._mergeStructs.length === 0) return;
      const removed = repairSplitMapEntries(transaction);
      if (removed > 0) onRepaired(removed, transaction.origin);
    } catch (error) {
      console.error("[hocus] map entry repair failed", error);
    }
  };
  doc.on("beforeObserverCalls", repair);
  return () => doc.off("beforeObserverCalls", repair);
}
