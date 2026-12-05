import type { HocuspocusProvider } from "@hocuspocus/provider";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { GIVEN_UP } from "@/lib/offline/local-doc-store";
import {
  type AcknowledgedClocks,
  acknowledge,
  heldElsewhere,
  restoredClientId,
} from "@/lib/sync/acknowledged-clocks";
import {
  type ClockRuns,
  HOLD_TIMEOUT_MS,
  splitDeletes,
} from "@/lib/sync/held-deletes";
import type { OverlapHint } from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import {
  anchorAt,
  encodedParent,
  firstContentDifference,
  integratedParent,
  isCollected,
  sameAnchor,
} from "@/lib/sync/struct-agreement";

/**
 * Catching a squat a reconnect would skip (#414).
 *
 * A session's sync step 2 sends only the clocks the server's state vector
 * lacks. If someone wrote this session's next clocks while it was away
 * (offline, or with frames in flight), the server's vector already covers
 * them, so the session's own items there are never sent, nothing is
 * refused, and the session and the server show different text for good.
 *
 * So a session remembers, per client id it wrote under, the clock the
 * server last acknowledged. When the server's sync step 1 shows more of
 * such an id than that, the session sends its own items from that clock
 * again. An honest server already holds them (frames that landed before a
 * disconnect), and the overlap check lets a repeat through; a squatter's
 * items there are a `placement` conflict, refused with a hint, and the
 * session re-issues them (`overlap-recovery.ts`).
 *
 * The ids earlier page loads on this device wrote under are stored with
 * the device copy, with their acknowledged clocks (`acknowledged-clocks.ts`,
 * #422). A page load restored from it takes in each one whose device lock
 * it gets (one session per device owns an id) and checks them as its own:
 * a squat at one of them is caught however long it runs. An id it holds
 * more of than the server without a stored clock (a copy saved before
 * #422) has no acknowledged clock, so everything the server holds of it is
 * sent again, unless another session on the device owns it; a squat at
 * least as long as its offline edits leaves the server ahead of the copy
 * and goes uncaught there, as for any id someone else kept writing under.
 *
 * The re-send stops at what the server holds: past that, the session's
 * sync step 2 already sends its items, and a run reaching past a clock the
 * server collected would be refused (`collected`) for nothing.
 *
 * While connected, the server can't refuse a squat that agrees with the
 * session's own placement: its frames are skipped as repeats. So the
 * session also checks every update it receives, before Yjs applies it:
 * structs under an id it wrote, at clocks it holds, must be its own
 * ({@link squattedClock}). If they aren't, it re-issues its clocks from
 * there at once and sends the server a delete over the squatted ones.
 */

/** y-protocols' message type and sync steps. */
const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

/** A sync frame's bytes, step and payload, or null for any other frame. */
type SyncFrame = {
  bytes: Uint8Array;
  step: number;
  payload: Uint8Array;
  /** Where the payload (with its length) starts and ends in `bytes`. */
  start: number;
  end: number;
};

function syncPayload(data: ArrayBuffer | Uint8Array): SyncFrame | null {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const decoder = decoding.createDecoder(bytes);
    decoding.readVarString(decoder);
    if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return null;
    const step = decoding.readVarUint(decoder);
    const start = decoder.pos;
    const payload = decoding.readVarUint8Array(decoder);
    return { bytes, step, payload, start, end: decoder.pos };
  } catch {
    return null;
  }
}

/** `frame` with `payload` in place of its own. */
function withPayload(frame: SyncFrame, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeUint8Array(encoder, frame.bytes.subarray(0, frame.start));
  encoding.writeVarUint8Array(encoder, payload);
  encoding.writeUint8Array(encoder, frame.bytes.subarray(frame.end));
  return encoding.toUint8Array(encoder);
}

/**
 * This session's clocks the server holds past their last acknowledgement,
 * per client id: what {@link unverifiedUpdate} sends again, and where
 * received deletes wait for its outcome (`held-deletes.ts`). Null when
 * there are none.
 */
export function unverifiedRuns(
  doc: Y.Doc,
  server: ReadonlyMap<number, number>,
  clocks: AcknowledgedClocks,
): Map<number, [from: number, to: number]> | null {
  const runs = new Map<number, [from: number, to: number]>();
  for (const client of doc.store.clients.keys()) {
    const state = Y.getState(doc.store, client);
    // The document's own id: every clock is this session's.
    const acknowledged =
      clocks.get(client) ?? (client === doc.clientID ? 0 : undefined);
    const held = Math.min(server.get(client) ?? 0, state);
    if (acknowledged !== undefined && held > acknowledged)
      runs.set(client, [acknowledged, held]);
    // An earlier page load's id with no stored clock, unless another
    // session on this device owns it.
    else if (
      acknowledged === undefined &&
      held > 0 &&
      state > held &&
      !heldElsewhere(clocks, client)
    )
      runs.set(client, [0, held]);
  }
  return runs.size === 0 ? null : runs;
}

/**
 * This session's items the server holds past their last acknowledgement,
 * as an update to send again, or null when there are none.
 */
export function unverifiedUpdate(
  doc: Y.Doc,
  server: ReadonlyMap<number, number>,
  clocks: AcknowledgedClocks,
): Uint8Array | null {
  const runs = unverifiedRuns(doc, server, clocks);
  return runs ? encodeRuns(doc, runs) : null;
}

/**
 * `doc`'s structs over each client's `[from, to)`, as a V1 update without
 * deletes: `encodeStateAsUpdate` can't stop at a clock.
 */
function encodeRuns(
  doc: Y.Doc,
  runs: ReadonlyMap<number, [from: number, to: number]>,
): Uint8Array {
  const encoder = new Y.UpdateEncoderV1();
  encoding.writeVarUint(encoder.restEncoder, runs.size);
  for (const [client, [from, to]] of runs) {
    const structs = doc.store.clients.get(client) ?? [];
    const first = Y.findIndexSS(structs, from);
    const last = Y.findIndexSS(structs, to - 1);
    encoding.writeVarUint(encoder.restEncoder, last - first + 1);
    encoder.writeClient(client);
    encoding.writeVarUint(encoder.restEncoder, from);
    for (let index = first; index <= last; index++) {
      const struct = structs[index];
      const offset = index === first ? from - struct.id.clock : 0;
      endingAt(struct, to).write(encoder, offset);
    }
  }
  encoding.writeVarUint(encoder.restEncoder, 0); // no deletes
  return encoder.toUint8Array();
}

/** `struct`, or a copy of it that ends at `to`. */
function endingAt(struct: Y.Item | Y.GC, to: number): Y.Item | Y.GC {
  const length = to - struct.id.clock;
  if (length >= struct.length) return struct;
  if (!(struct instanceof Y.Item)) return new Y.GC(struct.id, length);
  const content = struct.content.copy();
  content.splice(length);
  return new Y.Item(
    struct.id,
    null,
    struct.origin,
    null,
    struct.rightOrigin,
    struct.parent,
    struct.parentSub,
    content,
  );
}

/** Whether `client` is an id this session wrote under and still holds. */
const wroteUnder = (doc: Y.Doc, clocks: AcknowledgedClocks, client: number) =>
  client === doc.clientID || (clocks.get(client) ?? GIVEN_UP) < GIVEN_UP;

/**
 * Whether an update (V1) holds only one client's structs, under an id
 * `wrote` rejects: read from its header, so the common case, an update of
 * someone else's, decodes nothing.
 */
function onlyOthers(update: Uint8Array, wrote: (client: number) => boolean) {
  try {
    const decoder = decoding.createDecoder(update);
    const blocks = decoding.readVarUint(decoder);
    if (blocks === 0) return true;
    if (blocks > 1) return false;
    decoding.readVarUint(decoder); // structs in the block
    return !wrote(decoding.readVarUint(decoder));
  } catch {
    return true; // Yjs refuses it too
  }
}

type DecodedUpdate = ReturnType<typeof Y.decodeUpdate>;

/** A received frame's delete set and its collected structs, by client. */
interface Frame {
  ds: DecodedUpdate["ds"];
  collected: Map<number, Y.GC[]>;
}

function frameOf({ structs, ds }: DecodedUpdate): Frame {
  const collected = new Map<number, Y.GC[]>();
  for (const struct of structs) {
    if (!(struct instanceof Y.GC)) continue;
    const runs = collected.get(struct.id.client);
    if (runs) runs.push(struct);
    else collected.set(struct.id.client, [struct]);
  }
  for (const runs of collected.values())
    runs.sort((a, b) => a.id.clock - b.id.clock);
  return { ds, collected };
}

/** Whether a collected struct in `frame` covers `id` (binary search). */
function collectedIn(frame: Frame, id: Y.ID): boolean {
  const runs = frame.collected.get(id.client);
  if (!runs) return false;
  let low = 0;
  let high = runs.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const run = runs[middle];
    if (id.clock < run.id.clock) high = middle - 1;
    else if (id.clock >= run.id.clock + run.length) low = middle + 1;
    else return true;
  }
  return false;
}

const parentItem = (item: Y.Item) =>
  item.parent instanceof Y.AbstractType ? item.parent._item : null;

/**
 * Whether a block above `item` is deleted here or in `frame`'s delete set.
 * Yjs collects everything under a deleted block, and the frames that bring
 * such a delete (the stored state Hocuspocus broadcasts on load, sync step
 * 2) name only that block in their delete set, not the collected content
 * below it (a paragraph's text sits two levels down), so the walk climbs
 * through ancestors the frame collects too. A chain of collected structs
 * alone ends at a live block or the root: still a plant.
 */
function deletedAbove(item: Y.Item, frame: Frame): boolean {
  for (
    let parent = parentItem(item);
    parent !== null;
    parent = parentItem(parent)
  ) {
    if (parent.deleted || Y.isDeleted(frame.ds, parent.id)) return true;
    if (!collectedIn(frame, parent.id)) return false;
  }
  return false;
}

/**
 * Where a received update (V1) writes clocks this session wrote with
 * something it didn't write there: another placement, other content, or
 * deleted or collected content over its live items. Honest copies of its
 * items only ever repeat them (the server echoes every update to its
 * sender too), and its own deleted items match anything. Null when every
 * overlap is its own.
 *
 * Under an id taken in from the device copy (#422), deleted or collected
 * content over a live item is a delete the copy missed, never counted as a
 * squat: the copy is saved on a debounce, so an earlier page load's last
 * deletes often reached the server and not the copy, and the server sends
 * those items again (Hocuspocus broadcasts a document's stored state as it
 * loads it, which can reach the reload before its own sync). Re-issuing
 * them would bring the deleted content back. A collected struct counts as
 * such a delete only when a block above the live item is deleted (Yjs
 * collects nothing else; see `deletedAbove`), so a GC plant at a stored
 * id's next clocks is still caught. A plant with the owner's placement and
 * deleted content at such an id goes uncaught, as before #422 (#428);
 * another placement or other content is still caught.
 */
export function squattedClock(
  doc: Y.Doc,
  update: Uint8Array,
  clocks: AcknowledgedClocks,
): OverlapHint | null {
  const wrote = (client: number) => wroteUnder(doc, clocks, client);
  if (onlyOthers(update, wrote)) return null;
  let decoded: DecodedUpdate;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return null;
  }
  let built: Frame | null = null;
  const frame = () => {
    built ??= frameOf(decoded);
    return built;
  };
  for (const struct of decoded.structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    if (!wrote(struct.id.client)) continue;
    const clock = firstForeign(
      doc,
      struct,
      restoredClientId(clocks, struct.id.client),
      frame,
    );
    if (clock !== null) return { client: struct.id.client, clock };
  }
  return null;
}

/**
 * The first clock `incoming` holds that isn't `doc`'s own item there.
 * `restored`: the id came from the device copy, so deleted or collected
 * content over its live items is a delete the copy missed.
 */
function firstForeign(
  doc: Y.Doc,
  incoming: Y.Item | Y.GC,
  restored: boolean,
  frame: () => Frame,
): number | null {
  const { client, clock } = incoming.id;
  const end = Math.min(clock + incoming.length, Y.getState(doc.store, client));
  const structs = doc.store.clients.get(client);
  if (!structs || clock >= end) return null;
  for (
    let index = Y.findIndexSS(structs, clock);
    index < structs.length && structs[index].id.clock < end;
    index++
  ) {
    const own = structs[index];
    // Collected here: nothing left to compare.
    if (!(own instanceof Y.Item)) continue;
    const at = Math.max(clock, own.id.clock);
    if (!(incoming instanceof Y.Item)) {
      // Yjs collects an item only under a deleted block, so a collected
      // struct over a restored id's live item is a missed delete only when
      // a block above it is deleted here or in this frame.
      if (!own.deleted && !(restored && deletedAbove(own, frame()))) return at;
      continue;
    }
    if (
      !sameAnchor(
        anchorAt(incoming, at, encodedParent(incoming)),
        anchorAt(own, at, integratedParent(own)),
      )
    )
      return at;
    if (isCollected(own)) continue;
    if (isCollected(incoming)) {
      if (!own.deleted && !restored) return at;
      continue;
    }
    const differs = firstContentDifference(
      incoming,
      own,
      at,
      Math.min(end, own.id.clock + own.length),
    );
    if (differs !== null) return differs;
  }
  return null;
}

/** A delete-only update (V1) over one client's run of clocks. */
function deleteUpdate(client: number, clock: number, length: number) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0); // no structs
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint(encoder, clock);
  encoding.writeVarUint(encoder, length);
  return encoding.toUint8Array(encoder);
}

/** The provider's update message, for an update the document didn't emit. */
class UpdateFrame {
  readonly encoder = encoding.createEncoder();
  get({ documentName, update }: { documentName: string; update: Uint8Array }) {
    encoding.writeVarString(this.encoder, documentName);
    encoding.writeVarUint(this.encoder, MESSAGE_SYNC);
    encoding.writeVarUint(this.encoder, SYNC_UPDATE);
    encoding.writeVarUint8Array(this.encoder, update);
    return this.encoder;
  }
  toUint8Array() {
    return encoding.toUint8Array(this.encoder);
  }
}

/** The provider's own handling of a frame, which applies it. */
type FrameHandler = (event: MessageEvent) => void;

/** Deletes held over the clocks a reconnect's re-send covers (#428). */
type Hold = {
  runs: ClockRuns;
  deletes: Uint8Array[];
  /** Acknowledgements due until the re-send's, once it is sent. */
  due: number | null;
  /** The provider's unacknowledged count when last seen. */
  last: number;
  timer?: ReturnType<typeof setTimeout>;
};

/**
 * Watches `provider` for the server's sync step 1 and, right after the
 * provider answers it, sends the items {@link unverifiedUpdate} finds; and
 * checks every update it receives for someone else's items at this
 * session's clocks ({@link squattedClock}), re-issuing before Yjs applies
 * it. Returns the stop.
 *
 * Until that re-send's outcome is known, received deletes over its clocks
 * are held (`held-deletes.ts`, #428): the provider's `onMessage` is wrapped
 * on this instance, so it applies each frame without them. A provider
 * without one (a test double) gets the checks, and nothing is held.
 */
export function verifyOnSync(
  provider: HocuspocusProvider,
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
): () => void {
  const send = (update: Uint8Array): boolean => {
    if (!provider.isAttached) return false;
    provider.incrementUnsyncedChanges();
    provider.send(UpdateFrame as never, {
      documentName: provider.effectiveName,
      update,
    });
    return true;
  };
  const original = (provider as { onMessage?: FrameHandler }).onMessage;
  const canHold = typeof original === "function";
  let hold: Hold | null = null;
  /** Ends the hold: the deletes apply (`apply`) or come again on the rejoin. */
  const endHold = (apply: boolean) => {
    if (!hold) return;
    const { deletes, timer } = hold;
    hold = null;
    clearTimeout(timer);
    if (apply && deletes.length > 0)
      Y.applyUpdate(doc, Y.mergeUpdates(deletes), provider);
  };
  const onStep1 = (payload: Uint8Array) => {
    // A new sync: whatever was held comes again in its sync step 2.
    endHold(false);
    let server: Map<number, number>;
    try {
      server = Y.decodeStateVector(payload);
    } catch {
      return;
    }
    const runs = unverifiedRuns(doc, server, clocks);
    if (!runs) return;
    const held: Hold | null = canHold
      ? { runs, deletes: [], due: null, last: 0 }
      : null;
    hold = held;
    // The provider sends its sync step 2 right after this frame.
    queueMicrotask(() => {
      const sent = send(encodeRuns(doc, runs));
      if (!held || hold !== held) return;
      if (!sent) return endHold(false);
      held.due = held.last = provider.unsyncedChanges;
      held.timer = setTimeout(() => {
        if (hold === held) endHold(true);
      }, HOLD_TIMEOUT_MS);
    });
  };
  const checkSquat = (payload: Uint8Array) => {
    const hint = squattedClock(doc, payload, clocks);
    if (!hint) return;
    const end = Y.getState(doc.store, hint.client);
    const moved = reissueClocks(doc, hint, {
      awareness: provider.awareness,
      acknowledged: clocks,
    });
    // The re-issue's own update carries the moved items; the server still
    // holds the squatter's at those clocks.
    if (moved !== null)
      send(deleteUpdate(hint.client, hint.clock, end - hint.clock));
  };
  /** `data` as the provider should apply it. */
  const receive = (data: ArrayBuffer | Uint8Array): Uint8Array | null => {
    const frame = syncPayload(data);
    if (!frame) return null;
    if (frame.step === SYNC_STEP_1) {
      onStep1(frame.payload);
      return null;
    }
    if (frame.step !== SYNC_STEP_2 && frame.step !== SYNC_UPDATE) return null;
    // Checked as the server sent it, before Yjs applies any of it.
    checkSquat(frame.payload);
    if (!hold) return null;
    const split = splitDeletes(frame.payload, hold.runs);
    if (!split) return null;
    hold.deletes.push(split.held);
    return withPayload(frame, split.now);
  };
  const onMessage = ({ event }: { event: MessageEvent }) => {
    receive(event.data);
  };
  const wrapped: FrameHandler = (event) => {
    const data = receive(event.data);
    (original as FrameHandler).call(
      provider,
      data ? ({ data } as MessageEvent) : event,
    );
  };
  const onAcknowledged = ({ number }: { number: number }) => {
    if (hold?.due != null) {
      if (number < hold.last) hold.due -= hold.last - number;
      hold.last = number;
      // The re-send passed: its clocks are this session's own.
      if (hold.due <= 0) endHold(true);
    }
    if (number === 0 && provider.isSynced) acknowledge(doc, clocks);
  };
  // Refused, or the socket dropped: the rejoin's sync step 2 brings them.
  const onClose = () => endHold(false);
  const own = Object.getOwnPropertyDescriptor(provider, "onMessage");
  if (canHold) provider.onMessage = wrapped;
  else provider.on("message", onMessage);
  provider.on("unsyncedChanges", onAcknowledged);
  provider.on("close", onClose);
  provider.on("destroy", onClose);
  return () => {
    endHold(false);
    if (!canHold) provider.off("message", onMessage);
    else if (own) Object.defineProperty(provider, "onMessage", own);
    else delete (provider as { onMessage?: FrameHandler }).onMessage;
    provider.off("unsyncedChanges", onAcknowledged);
    provider.off("close", onClose);
    provider.off("destroy", onClose);
  };
}
