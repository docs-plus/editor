import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { markPendingRewritten } from "@/lib/security/sync-step2-pending";
import {
  firstEndingAfter,
  pendingByClient,
} from "@/lib/security/update-overlap";

/**
 * Deletes over clocks nobody has sent (#413).
 *
 * Yjs keeps a delete it can't apply yet in `store.pendingDs` and applies it
 * as soon as structs at those clocks arrive. So a delete set over clocks
 * another person hasn't written yet (their client id and next clock show in
 * awareness and broadcasts) deletes their keystrokes the moment they type
 * them, on the server and, through the delete set Yjs then broadcasts, on
 * every client.
 *
 * An honest client deletes only items it holds, and every item it holds
 * reaches the server before or with the delete: integrated (applied at
 * once), carried by the same update, or (when that update's structs wait
 * for a parent from another client) held pending next to the delete. So
 * once an update is applied, a pending delete is honest only over the
 * server's pending structs. Anything else is trimmed, never refused:
 * honest clients relay pending deletes too (Yjs puts a document's
 * `pendingDs` in every encoded state, so a device copy or an older sync
 * step 2 carries one), and refusing would lock them out.
 */

/** pendingDs → the pending structs update it was last checked against. */
const checked = new WeakMap<Uint8Array, Uint8Array | null>();

type Run = [clock: number, length: number];

/**
 * Trims the document's pending deletes to the clocks its pending structs
 * hold. Returns the clocks dropped. Decodes only when either changed since
 * the last check.
 */
export function trimPendingDeletes(document: Y.Doc): number {
  const { store } = document;
  const pendingDs = store.pendingDs;
  if (!pendingDs) return 0;
  const structs = store.pendingStructs?.update ?? null;
  if (checked.has(pendingDs) && checked.get(pendingDs) === structs) return 0;
  const held = pendingByClient(document);
  const kept = new Map<number, Run[]>();
  let dropped = 0;
  for (const [client, deletes] of Y.decodeUpdateV2(pendingDs).ds.clients) {
    const pending = held?.get(client) ?? [];
    const runs: Run[] = [];
    for (const { clock, len } of deletes) {
      const end = clock + len;
      let covered = 0;
      for (
        let index = firstEndingAfter(pending, clock);
        index < pending.length && pending[index].id.clock < end;
        index++
      ) {
        const struct = pending[index];
        const from = Math.max(clock, struct.id.clock);
        const to = Math.min(end, struct.id.clock + struct.length);
        runs.push([from, to - from]);
        covered += to - from;
      }
      dropped += len - covered;
    }
    if (runs.length > 0) kept.set(client, runs);
  }
  if (dropped === 0) {
    checked.set(pendingDs, structs);
    return 0;
  }
  store.pendingDs = kept.size === 0 ? null : encodeDeletes(kept);
  if (store.pendingDs) checked.set(store.pendingDs, structs);
  // A sync step 2 encoded before this and sent after it is encoded again.
  markPendingRewritten(document);
  return dropped;
}

/**
 * Trims after every transaction: an applied update leaves whatever it
 * couldn't delete in `pendingDs`, and a transaction that only does that
 * emits no `update` event. Calls `onTrim` with the clocks dropped and the
 * transaction's origin (the connection whose update carried them, or
 * relayed them).
 */
export function watchPendingDeletes(
  document: Y.Doc,
  onTrim: (dropped: number, origin: unknown) => void,
): void {
  document.on("afterTransaction", (transaction: Y.Transaction) => {
    const dropped = trimPendingDeletes(document);
    if (dropped > 0) onTrim(dropped, transaction.origin);
  });
}

/** A delete-only update in Yjs's V2 encoding, as `pendingDs` holds it. */
function encodeDeletes(byClient: ReadonlyMap<number, Run[]>): Uint8Array {
  const encoder = new Y.UpdateEncoderV2();
  encoding.writeVarUint(encoder.restEncoder, 0); // no structs
  encoding.writeVarUint(encoder.restEncoder, byClient.size);
  // Yjs writes delete sets with the highest client first.
  for (const [client, runs] of [...byClient].sort((a, b) => b[0] - a[0])) {
    encoder.resetDsCurVal();
    encoding.writeVarUint(encoder.restEncoder, client);
    encoding.writeVarUint(encoder.restEncoder, runs.length);
    for (const [clock, length] of runs.sort((a, b) => a[0] - b[0])) {
      encoder.writeDsClock(clock);
      encoder.writeDsLen(length);
    }
  }
  return encoder.toUint8Array();
}
