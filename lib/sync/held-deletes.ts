import * as encoding from "lib0/encoding";
import * as Y from "yjs";

/**
 * Deletes over a session's own unverified clocks, held until its reconnect
 * re-send is checked (#428). Clocks it never sent are re-issued before
 * this (`sent-clocks.ts`, #442), so the hold is what still covers frames
 * that were in flight when the socket dropped.
 *
 * Client ids aren't authenticated: while a person is away, someone can
 * write text under their id at their next clocks (somewhere of their own,
 * in a paragraph they keep live) and delete just that text. When the
 * person reconnects with offline edits at those clocks, their state vector
 * already covers them, so the server's sync step 2 carries no structs
 * there, only the delete set over them. Applied as it comes, it deletes
 * the person's own live offline text before the `placement` refusal of
 * their re-send (`overlap-verify.ts`) arrives, and the re-issue then moves
 * text that is already deleted: gone for everyone.
 *
 * So, from the server's sync step 1 until the re-send's outcome is known,
 * a session leaves out of every frame it receives the deletes over the
 * clocks its re-send covers ({@link splitDeletes}), and keeps them. The
 * outcome is explicit: right after the re-send the session sends a sync
 * check, which the server echoes once every frame before it is applied
 * (`sync-check.ts`); the provider's acknowledgement count can't tell, as it
 * restarts on every open while offline frames are still in flight.
 *
 * - Echoed: its clocks there are its own, so the deletes are honest (a
 *   peer deleted text whose acknowledgement the dropped socket lost) and
 *   apply now.
 * - Refused (the document closes before the check is read), or the socket
 *   closed first: they are dropped. Yjs puts a document's whole delete set
 *   in every sync step 2, so the rejoin brings them again; after a
 *   re-issue they name only clocks the session gave up, and hit only the
 *   old-id copies it deletes anyway.
 * - Unanswered within {@link HOLD_TIMEOUT_MS} (a slow uplink, a stalled
 *   server): dropped too, and the session syncs again, waiting twice as
 *   long each time. After {@link HOLD_RESYNCS} re-syncs they stay held and
 *   the session pauses. An unanswered re-send never counts as accepted.
 */

/** How long a re-send's check waits for its echo, doubling per re-sync. */
export const HOLD_TIMEOUT_MS = 10_000;

/**
 * Re-syncs after an unanswered check before the session pauses: 10, 20, 40
 * and 80 s without an echo, about 2.5 min in all.
 */
export const HOLD_RESYNCS = 3;

/** Clocks `[from, to)` per client. */
export type ClockRuns = ReadonlyMap<
  number,
  readonly [from: number, to: number]
>;

type Deletes = Map<number, [clock: number, length: number][]>;

/**
 * `update` (V1) split into what applies now and the deletes over `held`,
 * or null when its delete set doesn't reach `held` (the update applies as
 * it is). Its structs always apply now.
 */
export function splitDeletes(
  update: Uint8Array,
  held: ClockRuns,
): { now: Uint8Array; held: Uint8Array } | null {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return null; // Yjs refuses it too
  }
  const now: Deletes = new Map();
  const later: Deletes = new Map();
  for (const [client, deletes] of decoded.ds.clients) {
    const run = held.get(client);
    for (const { clock, len } of deletes) {
      const end = clock + len;
      const from = run ? Math.max(clock, run[0]) : end;
      const to = run ? Math.min(end, run[1]) : end;
      if (from >= to) {
        push(now, client, clock, len);
        continue;
      }
      push(later, client, from, to - from);
      if (clock < from) push(now, client, clock, from - clock);
      if (to < end) push(now, client, to, end - to);
    }
  }
  if (later.size === 0) return null;
  return {
    now: encodeUpdate(decoded.structs, now),
    held: encodeUpdate([], later),
  };
}

function push(deletes: Deletes, client: number, clock: number, len: number) {
  const runs = deletes.get(client);
  if (runs) runs.push([clock, len]);
  else deletes.set(client, [[clock, len]]);
}

/**
 * A V1 update of decoded `structs` (in their decoded order: runs of one
 * client's consecutive clocks) and `deletes`, as Yjs's own update writer
 * encodes them.
 */
function encodeUpdate(
  structs: ReturnType<typeof Y.decodeUpdate>["structs"],
  deletes: Deletes,
): Uint8Array {
  const encoder = new Y.UpdateEncoderV1();
  const blocks: (typeof structs)[] = [];
  for (const struct of structs) {
    const block = blocks.at(-1);
    const last = block?.at(-1);
    if (
      block &&
      last &&
      last.id.client === struct.id.client &&
      last.id.clock + last.length === struct.id.clock
    )
      block.push(struct);
    else blocks.push([struct]);
  }
  encoding.writeVarUint(encoder.restEncoder, blocks.length);
  for (const block of blocks) {
    encoding.writeVarUint(encoder.restEncoder, block.length);
    encoder.writeClient(block[0].id.client);
    encoding.writeVarUint(encoder.restEncoder, block[0].id.clock);
    for (const struct of block) struct.write(encoder, 0);
  }
  encoding.writeVarUint(encoder.restEncoder, deletes.size);
  for (const [client, runs] of deletes) {
    encoder.resetDsCurVal();
    encoding.writeVarUint(encoder.restEncoder, client);
    encoding.writeVarUint(encoder.restEncoder, runs.length);
    for (const [clock, len] of runs) {
      encoder.writeDsClock(clock);
      encoder.writeDsLen(len);
    }
  }
  return encoder.toUint8Array();
}
