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
 *
 * Before an update is applied, pending deletes over the clocks its own
 * structs write go too, even over pending structs it repeats: Yjs would
 * apply them to its structs as they land. An attacker who plants a struct
 * at someone's next clock (#414), pending on a gap, with a delete over it,
 * would otherwise delete what that person types there if the plant
 * matches it. An honest update loses nothing: it carries its own deletes,
 * and a relay carries the document's `pendingDs`.
 */

/** pendingDs → the pending structs update it was last checked against. */
const checked = new WeakMap<Uint8Array, Uint8Array | null>();

type Run = [from: number, to: number];

/**
 * Trims the document's pending deletes to the clocks its pending structs
 * hold, less the clocks an incoming update writes (`written`, per client,
 * from `writtenRuns`). Returns the clocks dropped. Without `written`,
 * decodes only when either changed since the last check.
 */
export function trimPendingDeletes(
  document: Y.Doc,
  written?: ReadonlyMap<number, readonly Run[]>,
): number {
  const { store } = document;
  const pendingDs = store.pendingDs;
  if (!pendingDs) return 0;
  const structs = store.pendingStructs?.update ?? null;
  if (!written && checked.has(pendingDs) && checked.get(pendingDs) === structs)
    return 0;
  const held = pendingByClient(document);
  const kept = new Map<number, [clock: number, length: number][]>();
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
        for (const [keptFrom, keptTo] of outside(
          from,
          to,
          written?.get(client),
        )) {
          runs.push([keptFrom, keptTo - keptFrom]);
          covered += keptTo - keptFrom;
        }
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

/** The parts of `[from, to)` outside every run of `cut`. */
function outside(from: number, to: number, cut?: readonly Run[]): Run[] {
  let parts: Run[] = [[from, to]];
  for (const [cutFrom, cutTo] of cut ?? []) {
    if (cutTo <= from || cutFrom >= to) continue;
    parts = parts.flatMap(
      ([a, b]): Run[] =>
        [
          [a, Math.min(b, cutFrom)],
          [Math.max(a, cutTo), b],
        ].filter(([x, y]) => x < y) as Run[],
    );
  }
  return parts;
}

/** A delete-only update in Yjs's V2 encoding, as `pendingDs` holds it. */
function encodeDeletes(
  byClient: ReadonlyMap<number, [clock: number, length: number][]>,
): Uint8Array {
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
