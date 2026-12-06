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
  CheckOvertake,
  EMPTY_UPDATE,
  queuedAnswers,
} from "@/lib/sync/check-overtake";
import {
  type ClockRuns,
  HOLD_RESYNCS,
  HOLD_TIMEOUT_MS,
  splitDeletes,
} from "@/lib/sync/held-deletes";
import type { OverlapHint } from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import {
  registerSentClocks,
  SentClocks,
  unsentHeld,
} from "@/lib/sync/sent-clocks";
import {
  type Anchor,
  anchorAt,
  encodedParent,
  firstContentDifference,
  integratedParent,
  isCollected,
  sameAnchor,
} from "@/lib/sync/struct-agreement";
import {
  encodeSyncCheck,
  parseSyncChecked,
  syncCheckNonce,
} from "@/lib/sync/sync-check";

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
 *
 * A squat at clocks the session never sent needs no refusal (#442): when
 * the server's sync step 1 holds an id's clocks past anything the session
 * handed to an open socket before that connection (`sent-clocks.ts`), no
 * peer could have seen them, so the session re-issues that id from its
 * last acknowledged clock before answering, and nothing there is re-sent
 * or held. A plant with the person's exact placement and deleted content
 * passes the re-send as a repeat, so it is caught only this way.
 */

/** y-protocols' message type and sync steps; Hocuspocus's other types. */
const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;
const MESSAGE_STATELESS = 5;
const MESSAGE_SYNC_STATUS = 8;

/** A sync frame's bytes, step and payload. */
type SyncFrame = {
  bytes: Uint8Array;
  step: number;
  payload: Uint8Array;
  /** Where the payload (with its length) starts and ends in `bytes`. */
  start: number;
  end: number;
};

/**
 * A frame from the server, as far as this file reads it: a sync frame, an
 * acknowledgement (Hocuspocus's sync status), or a stateless payload. Null
 * for anything else.
 */
type Incoming =
  | { kind: "sync"; frame: SyncFrame }
  | { kind: "status"; applied: boolean }
  | { kind: "stateless"; payload: string };

function readIncoming(data: ArrayBuffer | Uint8Array): Incoming | null {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const decoder = decoding.createDecoder(bytes);
    decoding.readVarString(decoder);
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC_STATUS)
      return { kind: "status", applied: decoding.readVarInt(decoder) === 1 };
    if (type === MESSAGE_STATELESS)
      return { kind: "stateless", payload: decoding.readVarString(decoder) };
    if (type !== MESSAGE_SYNC) return null;
    const step = decoding.readVarUint(decoder);
    const start = decoder.pos;
    const payload = decoding.readVarUint8Array(decoder);
    return {
      kind: "sync",
      frame: { bytes, step, payload, start, end: decoder.pos },
    };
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
  /** Its items, for {@link overwrittenIn}. */
  items: Y.Item[];
  /** The highest client id at each item anchor, built on first use. */
  latest?: Map<string, number>;
}

function frameOf({ structs, ds }: DecodedUpdate): Frame {
  const collected = new Map<number, Y.GC[]>();
  const items: Y.Item[] = [];
  for (const struct of structs) {
    if (struct instanceof Y.Item) items.push(struct);
    if (!(struct instanceof Y.GC)) continue;
    const runs = collected.get(struct.id.client);
    if (runs) runs.push(struct);
    else collected.set(struct.id.client, [struct]);
  }
  for (const runs of collected.values())
    runs.sort((a, b) => a.id.clock - b.id.clock);
  return { ds, collected, items };
}

/**
 * One string per anchor that {@link sameAnchor} takes as the same. The two
 * forms are tagged: an entry written from a previous value P (origin P) and
 * the first item in a type whose item is P (parent P) are other anchors.
 */
function anchorKey({ origin, right, parent, sub }: Anchor): string {
  const id = (at: Y.ID | null) => (at ? [at.client, at.clock] : null);
  if (origin !== null || right !== null)
    return JSON.stringify(["o", id(origin), id(right)]);
  return JSON.stringify([
    "p",
    typeof parent === "string" ? parent : id(parent),
    sub,
  ]);
}

/**
 * Whether `frame` overwrites `own`, a live map entry (an attribute): it
 * deletes it, and holds an entry at the same key written from the same
 * state under a higher client id. The delete is what makes this safe: the
 * frame deletes `own` everywhere, so it converges whatever the other entry
 * becomes (it may itself be collected or deleted in the same frame); the
 * higher id only narrows the exemption to what a concurrent write that won
 * looks like. Never drop the delete-set check.
 *
 * The honest case (#444): two windows set a title's id on their first
 * edit at once. The server took the other's entry first, so it collected
 * this session's as it landed, and Hocuspocus merges a turn's broadcasts
 * into one frame, which can bring both before this session saw the
 * other's entry. Content written over a live entry, an entry the frame
 * leaves live, and a list item stay squats.
 */
function overwrittenIn(own: Y.Item, frame: Frame): boolean {
  if (own.parentSub === null || !Y.isDeleted(frame.ds, own.id)) return false;
  if (!frame.latest) {
    frame.latest = new Map();
    for (const item of frame.items) {
      const key = anchorKey(anchorAt(item, item.id.clock, encodedParent(item)));
      frame.latest.set(
        key,
        Math.max(frame.latest.get(key) ?? -1, item.id.client),
      );
    }
  }
  const key = anchorKey(anchorAt(own, own.id.clock, integratedParent(own)));
  return (frame.latest.get(key) ?? -1) > own.id.client;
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
 *
 * Deleted content over a live map entry that the same frame overwrites is
 * no squat either, under any id ({@link overwrittenIn}, #444).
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
      if (!own.deleted && !restored && !overwrittenIn(own, frame())) return at;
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

/** WebSocket's `readyState` while open. */
const SOCKET_OPEN = 1;

/** The provider's shared socket, if it has one to read (not a test double). */
const websocketOf = (provider: HocuspocusProvider) =>
  (
    provider.configuration as
      | Partial<HocuspocusProvider["configuration"]>
      | undefined
  )?.websocketProvider;

/**
 * Whether `provider`'s frames go straight out: its socket is open. A
 * provider without a socket to read (a test double) counts as open from
 * an `open` to a `close` (`opened`).
 */
function socketOpen(provider: HocuspocusProvider, opened: boolean): boolean {
  const socket = websocketOf(provider)?.webSocket;
  return socket === undefined ? opened : socket?.readyState === SOCKET_OPEN;
}

/** A sync step 1, as the provider's `forceSync` sends it. */
class Step1Frame {
  readonly encoder = encoding.createEncoder();
  get({ documentName, document }: { documentName: string; document: Y.Doc }) {
    encoding.writeVarString(this.encoder, documentName);
    encoding.writeVarUint(this.encoder, MESSAGE_SYNC);
    encoding.writeVarUint(this.encoder, SYNC_STEP_1);
    encoding.writeVarUint8Array(this.encoder, Y.encodeStateVector(document));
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
  /** The held deletes, merged; null while none arrived (or were dropped). */
  deletes: Uint8Array | null;
  /** The sync check sent right after the re-send. */
  nonce: string | null;
};

/**
 * Drops from `relay` every id `update` writes under, past what the server
 * held when the relay began, with items other than this session's: someone
 * else's frame over the relay's clocks reached the server before the relay
 * did. The server broadcasts the relay back to its sender too, which
 * matches item for item.
 */
function dropRelayed(doc: Y.Doc, relay: Relay, update: Uint8Array): void {
  let decoded: DecodedUpdate;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    relay.clocks.clear();
    return;
  }
  let built: Frame | null = null;
  const frame = () => {
    built ??= frameOf(decoded);
    return built;
  };
  for (const struct of decoded.structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    if (!relay.clocks.has(client)) continue;
    if (clock + struct.length <= (relay.held.get(client) ?? 0)) continue;
    if (firstForeign(doc, struct, false, frame) !== null)
      relay.clocks.delete(client);
  }
}

/**
 * Ids this session doesn't own that its sync step 2 relays, until the
 * check after it is echoed (`SentClocks.relaying`).
 */
type Relay = {
  nonce: string | null;
  /** The clock each id's relay reaches. */
  clocks: Map<number, number>;
  /** The server's sync step 1 the relay answers. */
  held: ReadonlyMap<number, number>;
};

/** A sync check sent and not echoed yet (`sync-check.ts`). */
type Check = {
  nonce: string;
  /** The document's state vector when it was sent: what its echo proves. */
  upTo: Map<number, number>;
  /** Frames sent after it that the server will acknowledge. */
  sentAfter: number;
};

/** Checks kept per connection; an older one's echo is never awaited. */
const MAX_CHECKS = 8;

export type VerifyOptions = {
  /**
   * A re-send went unanswered through every re-sync ({@link HOLD_RESYNCS}):
   * the deletes stay held, and the session should pause until a reload.
   */
  onStuck?: () => void;
};

/**
 * Watches `provider` for the server's sync step 1 and, right after the
 * provider answers it, sends the items {@link unverifiedUpdate} finds; and
 * checks every update it receives for someone else's items at this
 * session's clocks ({@link squattedClock}), re-issuing before Yjs applies
 * it. Returns the stop.
 *
 * After every sync's frames it sends a sync check (`sync-check.ts`), whose
 * echo proves the server applied all of them. Until the check after a
 * re-send is echoed, received deletes over the re-send's clocks are held
 * (`held-deletes.ts`, #428): the provider's `onMessage` is wrapped on this
 * instance, so it applies each frame without them.
 *
 * - Echoed: the re-send passed, so the deletes apply.
 * - Refused (the document closes first), closed, or a new sync: dropped;
 *   the next sync step 2 brings them again.
 * - Unanswered after {@link HOLD_TIMEOUT_MS} (doubling): dropped, and the
 *   session syncs again on the same connection; the server answers that
 *   sync only after everything sent before it, so a slow uplink catches
 *   up. After {@link HOLD_RESYNCS} re-syncs, the deletes stay held and
 *   `onStuck` pauses the session. Never applied without an echo, except
 *   on a server that doesn't echo (below).
 *
 * Before that, the ids whose clocks the server holds past anything sent
 * before the connection opened are re-issued (`sent-clocks.ts`, #442).
 *
 * Acknowledged clocks move on echoes too: to the state the check covered,
 * then by counting the server's acknowledgements of the frames sent after
 * it. The provider's own count can't be used: it restarts at 1 on every
 * open, while frames queued offline go out after that, so it reaches 0
 * with frames still in flight.
 *
 * A Hocus older than #434 never echoes (a Hocus rolled back alone, #443).
 * A current one echoes each check before it answers any later frame, so
 * when an acknowledgement of a frame sent after a check comes before the
 * check's echo, the server read the check and ignored it
 * (`check-overtake.ts`, #464). Right after a check with no echo on the
 * connection yet, the session sends an empty update, so the answer comes
 * at once even while nobody types. Then the session falls back to what it
 * did before #434 for the rest of the connection: it holds nothing and
 * acknowledges by the provider's count, and doesn't pause. The count is
 * kept only on a socket the session's provider was attached to as it opened
 * (an earlier session of the document could be owed acknowledgements on a
 * socket it joined open, #494 review), so after a Hocus-only rollback only
 * sessions attached across the reconnect get the fast sign. The slower sign stays as a
 * backstop, for when the count is unknown: every check waits
 * for its echo, held or not, so such a connection re-syncs too, and when
 * the server has answered all {@link HOLD_RESYNCS} re-syncs and no check
 * of the connection was ever echoed, the session falls back the same way.
 * One echo on the connection rules either out, so a current Hocus that
 * skips one echo still pauses.
 *
 * A provider without `onMessage` (a test double) gets the checks against
 * squats, nothing is held, no check is sent, and acknowledgements follow
 * the provider's count, as before #428.
 */
export function verifyOnSync(
  provider: HocuspocusProvider,
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
  { onStuck }: VerifyOptions = {},
): () => void {
  const original = (provider as { onMessage?: FrameHandler }).onMessage;
  const canHold = typeof original === "function";
  /** What this session handed to an open socket (#442); needs the hold's wiring. */
  const sent = canHold ? new SentClocks(doc) : null;
  if (sent) registerSentClocks(clocks, sent);
  /** Between an `open` and a `close`: the fallback for {@link socketOpen}. */
  let opened = false;
  /** Opened, and no frame received yet: the provider's queue is unsent. */
  let unflushed = false;
  let hold: Hold | null = null;
  /** Checks sent on this connection and not echoed, oldest first. */
  let checks: Check[] = [];
  /** Frames the server hasn't acknowledged; null until an echo says. */
  let unacked: number | null = null;
  /** The latest check's wait for its echo. */
  let waiting: { nonce: string; timer: ReturnType<typeof setTimeout> } | null =
    null;
  /** Checks that timed out in a row on this connection, without an echo. */
  let unanswered = 0;
  let relay: Relay | null = null;
  /** A check of this connection was echoed: its server answers checks. */
  let echoed = false;
  /** This connection's server ignores checks: as before #434 (#443). */
  let fallback = false;
  /**
   * The server refused a frame since the last echo without closing (a
   * read-only connection): the next echo doesn't prove its frames applied.
   */
  let refused = false;
  /** Acknowledgements against the latest check, for the fallback (#464). */
  const overtake = canHold ? new CheckOvertake() : null;
  /**
   * No socket open (the session starts, or its socket closed; a refusal's
   * close leaves it open): the next one is counted from its first frame, if
   * the provider is attached as it opens.
   */
  const awaitSocket = () => {
    if (websocketOf(provider)?.webSocket?.readyState !== SOCKET_OPEN)
      overtake?.awaitSocket();
  };
  awaitSocket();
  /** A read-only connection: the server refuses every frame it answers. */
  const readOnly = () =>
    (provider as { authorizedScope?: string }).authorizedScope === "readonly";
  /** A frame the server will acknowledge went out. */
  const counted = () => {
    if (unacked !== null) unacked += 1;
    const latest = checks.at(-1);
    if (latest) latest.sentAfter += 1;
  };
  const send = (update: Uint8Array): boolean => {
    if (!provider.isAttached) return false;
    provider.incrementUnsyncedChanges();
    provider.send(UpdateFrame as never, {
      documentName: provider.effectiveName,
      update,
    });
    counted();
    return true;
  };
  const sendCheck = (): string | null => {
    if (!provider.isAttached) return null;
    const nonce = syncCheckNonce();
    checks.push({
      nonce,
      upTo: Y.decodeStateVector(Y.encodeStateVector(doc)),
      sentAfter: 0,
    });
    if (checks.length > MAX_CHECKS) checks = checks.slice(-MAX_CHECKS);
    const watched = !echoed && !fallback && overtake?.watch(nonce);
    provider.sendStateless(encodeSyncCheck(nonce));
    // A frame the server answers right after the check, so the sign comes
    // at once. A read-only connection refuses it (`refused`): not sent.
    if (watched && !readOnly()) send(EMPTY_UPDATE);
    return nonce;
  };
  /**
   * Syncs again on this connection. Not `forceSync()`: it resets the
   * provider's count to 1 with frames still in flight, so the count would
   * reach 0, and the session look saved, before they are acknowledged. One
   * more counts the sync step 2 that answers the server's.
   */
  const resync = () => {
    if (!provider.isAttached) return;
    provider.incrementUnsyncedChanges();
    provider.send(Step1Frame as never, {
      documentName: provider.effectiveName,
      document: doc,
    });
  };
  /** Ends the hold: the deletes apply (`apply`) or come again on a sync. */
  const endHold = (apply: boolean) => {
    if (!hold) return;
    const { deletes } = hold;
    hold = null;
    if (apply && deletes) Y.applyUpdate(doc, deletes, provider);
  };
  const stopWaiting = () => {
    if (waiting) clearTimeout(waiting.timer);
    waiting = null;
  };
  /**
   * The server read the checks and answered a later frame without an echo
   * (#464), or every re-sync after them (#443): it doesn't echo. The
   * re-sends were handled without a refusal, which would have closed the
   * document first, so the next sync step 2 brings the deletes again and
   * they apply as they come.
   */
  const fallBack = () => {
    fallback = true;
    stopWaiting();
    overtake?.stop();
    endHold(false);
    resync();
  };
  /** No echo in time: drop what is held, and sync again (bounded). */
  const waitFor = (nonce: string) => {
    stopWaiting();
    const timer = setTimeout(
      () => {
        if (waiting?.nonce !== nonce) return;
        waiting = null;
        unanswered += 1;
        if (unanswered > HOLD_RESYNCS) {
          if (!echoed) return fallBack();
          // Held for good: the session pauses until a reload.
          if (hold) onStuck?.();
          return;
        }
        // The next sync step 2 brings them again.
        if (hold) hold.deletes = null;
        resync();
      },
      HOLD_TIMEOUT_MS * 2 ** unanswered,
    );
    waiting = { nonce, timer };
  };
  /**
   * Moves this session's clocks from `hint` on to a fresh id, and deletes
   * what the server holds there: the re-issue's own update carries only
   * the moved items.
   */
  const reissue = (hint: OverlapHint) => {
    const end = Y.getState(doc.store, hint.client);
    const moved = reissueClocks(doc, hint, {
      awareness: provider.awareness,
      acknowledged: clocks,
    });
    if (moved === null) return;
    send(deleteUpdate(hint.client, hint.clock, end - hint.clock));
    // The fresh id went out with the move.
    if (socketOpen(provider, opened)) sent?.wrote();
  };
  const onStep1 = (payload: Uint8Array) => {
    // The provider answers with its sync step 2, acknowledged in turn.
    counted();
    overtake?.replying();
    // A new sync: whatever was held comes again in its sync step 2.
    endHold(false);
    stopWaiting();
    relay = null;
    // One read of the device's records for the whole sync.
    const records = sent?.recorded();
    const bound = sent?.take(records);
    let server: Map<number, number>;
    try {
      server = Y.decodeStateVector(payload);
    } catch {
      return;
    }
    // Clocks no peer could have seen (#442): re-issued before the provider
    // answers, so its sync step 2 carries the moved items; never re-sent,
    // and what the server sends over them hits only the given-up id.
    const unsent = bound ? unsentHeld(doc, server, clocks, bound) : [];
    for (const hint of unsent) reissue(hint);
    const relayed = sent?.relaying(server, records);
    relay = relayed?.size
      ? { nonce: null, clocks: relayed, held: server }
      : null;
    const relaying = relay;
    const runs = unverifiedRuns(doc, server, clocks);
    const held: Hold | null =
      canHold && !fallback && runs
        ? { runs, deletes: null, nonce: null }
        : null;
    hold = held;
    // The provider sends its sync step 2 right after this frame.
    queueMicrotask(() => {
      if (runs && !send(encodeRuns(doc, runs))) {
        if (held && hold === held) endHold(false);
        if (relay === relaying) relay = null;
        return;
      }
      if (!canHold) return;
      const nonce = sendCheck();
      if (relaying && relay === relaying) {
        if (nonce === null) relay = null;
        else relaying.nonce = nonce;
      }
      if (nonce === null) {
        if (held && hold === held) endHold(false);
        return;
      }
      if (held && hold === held) held.nonce = nonce;
      // Held or not: an unanswered check re-syncs, so a server that never
      // echoes is told apart (#443).
      if (!fallback) waitFor(nonce);
    });
    // The server's sync step 2 answers the state vector sent before the
    // re-issue, so what others anchored on the given-up clocks would stay
    // pending here: sync again once the re-issue is out.
    if (unsent.length > 0) queueMicrotask(resync);
  };
  const onEcho = (nonce: string) => {
    const index = checks.findIndex((check) => check.nonce === nonce);
    if (index === -1) return;
    const check = checks[index];
    checks = checks.slice(index + 1);
    unanswered = 0;
    echoed = true;
    fallback = false;
    overtake?.stop();
    if (waiting?.nonce === nonce) stopWaiting();
    if (relay?.nonce === nonce) {
      // The relayed text reached the server, and nothing else came first.
      if (!refused) sent?.onRelayed(relay.clocks);
      relay = null;
    }
    if (refused) {
      // Handled, not all applied: acknowledge nothing until a clean echo.
      refused = false;
      unacked = null;
    } else {
      // Every frame sent before the check was applied.
      acknowledge(doc, clocks, check.upTo);
      if (checks.length === 0) {
        unacked = check.sentAfter;
        if (unacked === 0 && provider.isSynced) acknowledge(doc, clocks);
      }
    }
    // The re-send passed: its clocks are this session's own.
    if (hold?.nonce === nonce) endHold(true);
  };
  const onStatus = (applied: boolean) => {
    // A later frame's answer before the check's echo (#464).
    if (overtake?.acknowledged() && !echoed && !fallback) fallBack();
    if (!applied) refused = true;
    // Not applied, or more acknowledgements than frames: stop counting
    // until the next echo.
    if (!applied || unacked === 0) unacked = null;
    if (unacked === null) return;
    unacked -= 1;
    if (unacked === 0 && provider.isSynced) acknowledge(doc, clocks);
  };
  const checkSquat = (payload: Uint8Array) => {
    const hint = squattedClock(doc, payload, clocks);
    if (hint) reissue(hint);
  };
  /** `data` as the provider should apply it. */
  const receive = (data: ArrayBuffer | Uint8Array): Uint8Array | null => {
    // Attached to an already connected socket: no `connect` comes.
    onConnect();
    const incoming = readIncoming(data);
    if (!incoming) return null;
    if (incoming.kind === "status") {
      onStatus(incoming.applied);
      return null;
    }
    if (incoming.kind === "stateless") {
      const nonce = parseSyncChecked(incoming.payload);
      if (nonce !== null) onEcho(nonce);
      return null;
    }
    const { frame } = incoming;
    if (frame.step === SYNC_STEP_1) {
      onStep1(frame.payload);
      return null;
    }
    if (frame.step !== SYNC_STEP_2 && frame.step !== SYNC_UPDATE) return null;
    // Checked as the server sent it, before Yjs applies any of it.
    checkSquat(frame.payload);
    if (relay) dropRelayed(doc, relay, frame.payload);
    if (!hold) return null;
    const split = splitDeletes(frame.payload, hold.runs);
    if (!split) return null;
    hold.deletes = hold.deletes
      ? Y.mergeUpdates([hold.deletes, split.held])
      : split.held;
    return withPayload(frame, split.now);
  };
  const onMessage = ({ event }: { event: MessageEvent }) => {
    receive(event.data);
  };
  let active = true;
  // Stopped while another wrapper sits on top of it: passes frames through.
  const wrapped: FrameHandler = (event) => {
    const data = active ? receive(event.data) : null;
    (original as FrameHandler).call(
      provider,
      data ? ({ data } as MessageEvent) : event,
    );
  };
  const onLocalUpdate = (_update: Uint8Array, origin: unknown) => {
    // The provider sends every update but its own, while attached.
    if (origin !== provider && provider.isAttached) counted();
  };
  /** Every transaction while frames go straight out, not to the queue. */
  const onCleanup = (transaction: Y.Transaction) => {
    if (!sent || !provider.isAttached || !socketOpen(provider, opened)) return;
    if (transaction.origin === provider) sent.received(clocks.keys());
    sent.wrote();
  };
  /** The provider's count: a test double's, or a server that doesn't echo. */
  const onCount = ({ number }: { number: number }) => {
    if ((!canHold || fallback) && number === 0 && provider.isSynced)
      acknowledge(doc, clocks);
  };
  // Refused, or the socket dropped: the rejoin's sync step 2 brings them.
  // Also on every open: a detach and attach emits no close, and a check
  // from before it must not be answered on the new connection.
  const onClose = () => {
    endHold(false);
    stopWaiting();
    overtake?.stop();
    relay = null;
    checks = [];
    unacked = null;
    refused = false;
    unanswered = 0;
    echoed = false;
    fallback = false;
  };
  // The flush comes after this document's sync step 1 only because
  // `collab-session` passes a fixed token: an async `token` would break it.
  const onOpen = () => {
    onClose();
    opened = true;
    unflushed = true;
    sent?.opened();
    const socket = websocketOf(provider);
    overtake?.opened(
      socket?.webSocket,
      () =>
        queuedAnswers(
          (socket as { messageQueue?: unknown } | undefined)?.messageQueue,
          provider.effectiveName,
        ),
      // False while `attach()` joins a socket already open (#494 review).
      provider.isAttached,
    );
  };
  /** Every frame the provider hands to the socket, for {@link overtake}. */
  const onOutgoing = ({
    message,
  }: {
    message: { encoder?: encoding.Encoder };
  }) => overtake?.sent(message, provider.effectiveName);
  /**
   * The socket is about to flush what it queued offline: on its own first
   * message, which can be another document's, so this one may get none
   * before a drop.
   */
  const onConnect = () => {
    if (!unflushed) return;
    unflushed = false;
    sent?.flushed();
  };
  const onDisconnect = () => {
    onClose();
    opened = false;
    unflushed = false;
    awaitSocket();
  };
  const own = Object.getOwnPropertyDescriptor(provider, "onMessage");
  if (canHold) {
    provider.onMessage = wrapped;
    provider.on("outgoingMessage", onOutgoing);
    doc.on("update", onLocalUpdate);
    doc.on("afterTransactionCleanup", onCleanup);
  } else provider.on("message", onMessage);
  // Unconditional: #458's fallback acknowledges on the provider's count.
  provider.on("unsyncedChanges", onCount);
  provider.on("open", onOpen);
  provider.on("connect", onConnect);
  provider.on("close", onDisconnect);
  // A forced close (no message for too long) emits `disconnect` only.
  provider.on("disconnect", onDisconnect);
  provider.on("destroy", onDisconnect);
  return () => {
    active = false;
    onClose();
    provider.off("unsyncedChanges", onCount);
    if (!canHold) provider.off("message", onMessage);
    else {
      provider.off("outgoingMessage", onOutgoing);
      doc.off("update", onLocalUpdate);
      doc.off("afterTransactionCleanup", onCleanup);
      const current = provider as { onMessage?: FrameHandler };
      // Restored only while on top; under another wrapper it passes through.
      if (current.onMessage === wrapped) {
        if (own) Object.defineProperty(provider, "onMessage", own);
        else delete current.onMessage;
      }
    }
    provider.off("open", onOpen);
    provider.off("connect", onConnect);
    provider.off("close", onDisconnect);
    provider.off("disconnect", onDisconnect);
    provider.off("destroy", onDisconnect);
  };
}
