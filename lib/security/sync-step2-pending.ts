import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import {
  holdsCollected,
  leavingCollectedOut,
} from "@/lib/security/collected-plants";
import { HOCUS_SYNC_MESSAGE_TYPES } from "@/lib/security/hocus-frame";

/**
 * The server's sync step 2 without its pending structs (#399 review) and
 * pending deletes (#413).
 *
 * Yjs puts a document's pending structs (`store.pendingStructs`, waiting on
 * an id the server lacks) in `encodeStateAsUpdate`, and Hocuspocus answers
 * every sync step 1 with that. A client then holds them pending too, and
 * integrates them the moment its own document has the missing id: before
 * the server decides what releasing them means. Someone who anchors a
 * forged struct on another person's next clock thus reaches that person
 * first, whatever the guard does on release (`map-entry-shape.ts`), and the
 * person's reconnect re-sends it as if they wrote it.
 *
 * In a star the server's broadcasts carry every struct once it integrates
 * (Yjs's update event holds what a transaction integrated, released pending
 * structs included, and Hocuspocus sends it to every connection, the
 * sender's too), so a client loses nothing by not holding them earlier.
 * The stored state keeps them: Hocus still retries them after a restart.
 *
 * Pending deletes (`pendingDs`) are left out for the same reason: the
 * server trims them (`pending-deletes.ts`), and a client holding a copy
 * would still apply it, deleting what someone writes at those clocks on
 * that client only. Deletes the server applies are in the transaction it
 * broadcasts, so a client never needs them earlier either.
 *
 * Collected structs, which may be planted at someone's next clocks (#421),
 * are left out of its delete set but for the ones the guard collected: it
 * would delete that person's own text there (`collected-plants.ts`).
 */

/**
 * Documents whose pending structs were cut, collected or dropped, or whose
 * pending deletes were trimmed, while loaded. Hocuspocus encodes sync step 2 in an async handler and sends it
 * one `await` later, so a frame can hold pending structs the guard has
 * since removed: `pendingStructs` may be null at send time, and the
 * removed clocks may even be integrated by then (a GC, or the writer's own
 * next value at a cut clock). Such a document's sync step 2 is always
 * encoded again at send time. Only a document someone forged updates into
 * gets here.
 */
const rewritten = new WeakSet<Y.Doc>();

/** Records that `document`'s pending structs or deletes lost some. */
export function markPendingRewritten(document: Y.Doc): void {
  rewritten.add(document);
}

/** y-protocols' `messageYjsSyncStep2`. */
const SYNC_STEP_2 = 1;

/**
 * `encodeStateAsUpdate(document, stateVector)` without the pending structs
 * and deletes, nor deletes over collected structs the guard didn't
 * collect. Synchronous, so nothing sees the store without them.
 */
export function encodeStateWithoutPending(
  document: Y.Doc,
  stateVector?: Uint8Array,
): Uint8Array {
  return leavingCollectedOut(document, () =>
    encodeWithoutPending(document, stateVector),
  );
}

function encodeWithoutPending(
  document: Y.Doc,
  stateVector?: Uint8Array,
): Uint8Array {
  const { store } = document;
  const { pendingStructs, pendingDs } = store;
  if (!pendingStructs && !pendingDs)
    return Y.encodeStateAsUpdate(document, stateVector);
  store.pendingStructs = null;
  store.pendingDs = null;
  try {
    return Y.encodeStateAsUpdate(document, stateVector);
  } finally {
    store.pendingStructs = pendingStructs;
    store.pendingDs = pendingDs;
  }
}

/**
 * The state vector a sync step 2 `update` of `document` answered: per
 * client, where the update starts sending integrated structs, or the
 * server's state when it sends none. Pending structs start at or past the
 * server's state, so they never lower it.
 */
function answeredStateVector(document: Y.Doc, update: Uint8Array): Uint8Array {
  const { from } = Y.parseUpdateMeta(update);
  const target = new Map<number, number>();
  for (const client of document.store.clients.keys()) {
    const state = Y.getState(document.store, client);
    const start = from.get(client);
    target.set(client, start !== undefined && start < state ? start : state);
  }
  return Y.encodeStateVector(target);
}

/**
 * `frame` (one the server sends) unchanged, or, for a sync step 2 of a
 * document holding pending structs or deletes (or whose pending structs or
 * deletes the guard rewrote) or collected structs, the same answer
 * encoded now, without them.
 * `documentOf` finds the open document by name. Every other frame costs a
 * few varint reads.
 */
export function withoutPendingStructs(
  frame: Uint8Array,
  documentOf: (name: string) => Y.Doc | undefined,
): Uint8Array {
  try {
    const decoder = decoding.createDecoder(frame);
    const keyStart = decoder.pos;
    const keyLength = decoding.readVarUint(decoder);
    const keyEnd = decoder.pos + keyLength;
    decoder.pos = keyEnd;
    const messageType = decoding.readVarUint(decoder);
    if (!HOCUS_SYNC_MESSAGE_TYPES.has(messageType)) return frame;
    if (decoding.readVarUint(decoder) !== SYNC_STEP_2) return frame;
    decoder.pos = keyStart;
    const key = decoding.readVarString(decoder);
    const separator = key.indexOf("\0");
    const document = documentOf(
      separator === -1 ? key : key.substring(0, separator),
    );
    if (!document) return frame;
    const { pendingStructs, pendingDs } = document.store;
    if (
      !pendingStructs &&
      !pendingDs &&
      !rewritten.has(document) &&
      !holdsCollected(document)
    )
      return frame;
    decoder.pos = keyEnd;
    decoding.readVarUint(decoder);
    decoding.readVarUint(decoder);
    const update = decoding.readVarUint8Array(decoder);
    const rest = decoding.readTailAsUint8Array(decoder);
    const answer = encodeStateWithoutPending(
      document,
      answeredStateVector(document, update),
    );
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, key);
    encoding.writeVarUint(encoder, messageType);
    encoding.writeVarUint(encoder, SYNC_STEP_2);
    encoding.writeVarUint8Array(encoder, answer);
    encoding.writeUint8Array(encoder, rest);
    return encoding.toUint8Array(encoder);
  } catch {
    // Not a frame this reads: sent as it is.
    return frame;
  }
}

/** The part of a socket Hocuspocus uses (its `WebSocketLike`). */
type SocketLike = {
  send(data: Uint8Array): unknown;
  close(code?: number, reason?: string): unknown;
  readonly readyState: number;
};

/**
 * `socket` for `Hocuspocus.handleConnection`, sending every frame through
 * {@link withoutPendingStructs}.
 */
export function withoutPendingSyncStep2(
  socket: SocketLike,
  documentOf: (name: string) => Y.Doc | undefined,
) {
  return {
    send: (data: Uint8Array) => {
      socket.send(withoutPendingStructs(data, documentOf));
    },
    close: (code?: number, reason?: string) => {
      socket.close(code, reason);
    },
    get readyState() {
      return socket.readyState;
    },
  };
}
