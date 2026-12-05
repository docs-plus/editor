import * as encoding from "lib0/encoding";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { anchorKey, COMMENT_ORIGIN, COMMENTS_ROOT } from "@/lib/comments/model";
import { GIVEN_UP } from "@/lib/offline/local-doc-store";
import {
  type AcknowledgedClocks,
  knownClientId,
  ownsClientId,
} from "@/lib/sync/acknowledged-clocks";
import { followClientId, type OverlapHint } from "@/lib/sync/overlap-hint";

/**
 * Recovery from a squatted client id (#414), on the server's overlap hint
 * or when a session sees someone else's items at clocks it wrote
 * (`overlap-verify.ts`). Loads with the session: that check re-issues
 * before Yjs applies the update it found, which a lazy load would miss.
 *
 * Client ids aren't authenticated: someone who reads a person's client id
 * and next clock (awareness and broadcasts show both) can write there
 * first. The person's own items at those clocks then never land: the
 * server refuses every update that re-sends them, or a re-send that skips
 * them leaves the person's copy apart from everyone else's.
 *
 * The squatted clocks can't be taken back, so the session renumbers its
 * own items there: the hinted client's items from the hinted clock on move
 * to a fresh client id, in place, and every reference to them follows.
 * The session's list keeps its order and content, and it no longer holds
 * the squatted ids at all, so nothing it writes later can point at them
 * (they name other items on the server). Its next sync step 2 sends the
 * renumbered items, which nobody else holds.
 *
 * The server then sends what it holds at those clocks (the squatter's
 * items, and any of the session's own frames that landed there with
 * another placement), and a pending delete over the clocks deletes them as
 * they arrive. Yjs also puts that delete in every sync step 2, so it
 * deletes the session's frames still queued from before the close, which
 * replay on the rejoin. What the squatter wrote past the session's own
 * clocks stays, as if written under any other id.
 *
 * Comment anchors (Yjs relative positions) on the moved items follow them.
 * Undo steps recorded before the move name the old ids, so undoing them
 * does nothing (the items there now are the squatter's, deleted and
 * collected), rather than restoring anything of the squatter's.
 */

/** Transaction origin of a re-issue: a local edit (synced and stored). */
const OVERLAP_RECOVERY_ORIGIN: unique symbol = Symbol(
  "tinydocy-overlap-recovery",
);

/** Client ids each document gave up: whatever arrives there isn't its own. */
const givenUp = new WeakMap<Y.Doc, Set<number>>();

/** A client id this document has never seen. */
function freshClientId(doc: Y.Doc): number {
  for (;;) {
    const id = crypto.getRandomValues(new Uint32Array(1))[0];
    if (id !== doc.clientID && !doc.store.clients.has(id)) return id;
  }
}

export type ReissueOptions = {
  /** The session's presence: it follows a new id. */
  awareness?: Awareness | null;
  /**
   * The session's acknowledged clocks (`acknowledged-clocks.ts`). Besides
   * its current id, it re-issues only the ids they own: ids it wrote under
   * or took in, and ids whose device lock it holds (#422), so two tabs
   * never re-issue one id twice. The hinted client is given up, so a
   * reconnect never sends its items again.
   */
  acknowledged?: AcknowledgedClocks;
  /**
   * Whose clocks are this session's, in place of `acknowledged`'s rule
   * (the desktop app, which has no acknowledged clocks yet).
   */
  owns?: (client: number) => boolean;
};

/**
 * Moves `doc`'s items of `hint.client` from `hint.clock` on to a fresh
 * client id and queues a delete of whatever the server holds at those
 * clocks. When the hinted client is the document's own, the document
 * writes under the fresh id from now on (and `awareness` follows). Returns
 * the fresh id, or null when there is nothing of this session's to move.
 */
export function reissueClocks(
  doc: Y.Doc,
  hint: OverlapHint,
  { awareness = null, acknowledged, owns }: ReissueOptions = {},
): number | null {
  const { client, clock } = hint;
  const end = Y.getState(doc.store, client);
  const gaveUp = givenUp.get(doc) ?? new Set<number>();
  const owned =
    client === doc.clientID ||
    (owns
      ? owns(client)
      : acknowledged !== undefined && ownsClientId(acknowledged, client));
  // Frames sent before the close replay on the rejoin and repeat the hint.
  if (clock >= end || gaveUp.has(client) || !owned) return null;
  // Collected clocks under an id neither this session nor its device copy
  // ever wrote (#428): a forged entry an old copy still holds, which the
  // guard collected. Re-issued as this session's own, its re-send would
  // be refused for its schema on every reload.
  if (
    hint.kind === "gc" &&
    acknowledged !== undefined &&
    !knownClientId(doc, acknowledged, client)
  )
    return null;
  const next = freshClientId(doc);
  doc.transact((transaction) => {
    renumber(transaction, client, clock, next);
  }, OVERLAP_RECOVERY_ORIGIN);
  // Nothing at those clocks is this session's any more.
  Y.applyUpdateV2(
    doc,
    encodeDelete(client, clock, end - clock),
    OVERLAP_RECOVERY_ORIGIN,
  );
  gaveUp.add(client);
  givenUp.set(doc, gaveUp);
  acknowledged?.set(client, GIVEN_UP);
  if (client === doc.clientID) {
    doc.clientID = next;
    if (awareness) followClientId(awareness, doc);
  }
  // After the switch, so the rewrite goes out under the fresh id.
  remapAnchors(doc, (id) =>
    id && id.client === client && id.clock >= clock
      ? Y.createID(next, id.clock - clock)
      : null,
  );
  return next;
}

/** Comment anchor keys: `a:<thread id>`. */
const ANCHOR_PREFIX = anchorKey("");

/**
 * Rewrites every comment anchor (`lib/comments/anchors.ts`) whose relative
 * position names a moved item, or the item holding a moved type, so the
 * thread stays on the text it was on. Free without comments.
 */
function remapAnchors(doc: Y.Doc, move: (id: Y.ID | null) => Y.ID | null) {
  if (!doc.share.has(COMMENTS_ROOT)) return;
  const comments = doc.getMap<unknown>(COMMENTS_ROOT);
  const remapped: [string, Record<string, unknown>][] = [];
  comments.forEach((value, key) => {
    if (!key.startsWith(ANCHOR_PREFIX) || !value || typeof value !== "object")
      return;
    const next: Record<string, unknown> = { ...value };
    let changed = false;
    for (const [field, bytes] of Object.entries(value)) {
      if (!(bytes instanceof Uint8Array)) continue;
      const moved = movePosition(bytes, move);
      if (!moved) continue;
      next[field] = moved;
      changed = true;
    }
    if (changed) remapped.push([key, next]);
  });
  if (remapped.length === 0) return;
  doc.transact(() => {
    for (const [key, value] of remapped) comments.set(key, value);
  }, COMMENT_ORIGIN);
}

/** `bytes` (an encoded relative position) through `move`, or null if unmoved. */
function movePosition(
  bytes: Uint8Array,
  move: (id: Y.ID | null) => Y.ID | null,
): Uint8Array | null {
  try {
    const position = Y.decodeRelativePosition(bytes);
    const item = move(position.item);
    const type = move(position.type);
    if (!item && !type) return null;
    if (item) position.item = item;
    if (type) position.type = type;
    return Y.encodeRelativePosition(position);
  } catch {
    return null;
  }
}

/**
 * Moves `client`'s structs from `clock` on to `next`, from clock 0, and
 * points every origin and redo link at them to the new ids. The update
 * the transaction emits carries the moved structs.
 */
function renumber(
  transaction: Y.Transaction,
  client: number,
  clock: number,
  next: number,
): void {
  const { store } = transaction.doc;
  const structs = splitAt(transaction, client, clock);
  const moved = structs.splice(Y.findIndexSS(structs, clock));
  if (structs.length === 0) store.clients.delete(client);
  const shift = (id: Y.ID): Y.ID =>
    id.client === client && id.clock >= clock
      ? Y.createID(next, id.clock - clock)
      : id;
  for (const struct of moved) struct.id = shift(struct.id);
  store.clients.set(next, moved);
  // As if `client` had always stopped at `clock`: Yjs merges and emits from
  // the state before the transaction, and `next` is new.
  transaction.beforeState.set(client, clock);
  for (const list of store.clients.values()) {
    for (const struct of list) {
      if (!(struct instanceof Y.Item)) continue;
      if (struct.origin) struct.origin = shift(struct.origin);
      if (struct.rightOrigin) struct.rightOrigin = shift(struct.rightOrigin);
      if (struct.redone) struct.redone = shift(struct.redone);
    }
  }
}

/** `client`'s structs, with one starting exactly at `clock`. */
function splitAt(
  transaction: Y.Transaction,
  client: number,
  clock: number,
): (Y.Item | Y.GC)[] {
  const structs = transaction.doc.store.clients.get(client) ?? [];
  const index = Y.findIndexSS(structs, clock);
  const struct = structs[index];
  if (struct.id.clock < clock) {
    if (struct instanceof Y.Item) {
      Y.getItemCleanStart(transaction, Y.createID(client, clock));
    } else {
      const diff = clock - struct.id.clock;
      structs.splice(
        index + 1,
        0,
        new Y.GC(Y.createID(client, clock), struct.length - diff),
      );
      struct.length = diff;
    }
  }
  return structs;
}

/** A delete-only update (V2) over one client's run of clocks. */
function encodeDelete(client: number, clock: number, length: number) {
  const encoder = new Y.UpdateEncoderV2();
  encoding.writeVarUint(encoder.restEncoder, 0); // no structs
  encoding.writeVarUint(encoder.restEncoder, 1);
  encoder.resetDsCurVal();
  encoding.writeVarUint(encoder.restEncoder, client);
  encoding.writeVarUint(encoder.restEncoder, 1);
  encoder.writeDsClock(clock);
  encoder.writeDsLen(length);
  return encoder.toUint8Array();
}
