import type { HocuspocusProvider } from "@hocuspocus/provider";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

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
 * An id it holds more of than the server without having written it (an
 * earlier page load's offline edits, from the device copy) has no
 * acknowledged clock, so everything the server holds of it is sent again.
 * Left uncaught: a squat at least as long as such offline edits, which
 * leaves the server ahead of the copy, as it is for any id someone else
 * kept writing under.
 */

/** Clock the server last acknowledged, per client id this session wrote. */
export type AcknowledgedClocks = Map<number, number>;

/** y-protocols' message type and sync step. */
const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const SYNC_UPDATE = 2;

/** The state vector in a server's sync step 1 frame, or null for any other. */
export function serverStateVector(
  data: ArrayBuffer | Uint8Array,
): Map<number, number> | null {
  try {
    const decoder = decoding.createDecoder(
      data instanceof Uint8Array ? data : new Uint8Array(data),
    );
    decoding.readVarString(decoder);
    if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return null;
    if (decoding.readVarUint(decoder) !== SYNC_STEP_1) return null;
    return Y.decodeStateVector(decoding.readVarUint8Array(decoder));
  } catch {
    return null;
  }
}

/** After every acknowledgement: what the server now holds of `doc`'s own id. */
export function acknowledge(doc: Y.Doc, clocks: AcknowledgedClocks): void {
  clocks.set(doc.clientID, Y.getState(doc.store, doc.clientID));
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
  const vector = new Map<number, number>();
  let any = false;
  for (const client of doc.store.clients.keys()) {
    const state = Y.getState(doc.store, client);
    // The document's own id: every clock is this session's.
    const acknowledged =
      clocks.get(client) ?? (client === doc.clientID ? 0 : undefined);
    const held = Math.min(server.get(client) ?? 0, state);
    if (acknowledged !== undefined && held > acknowledged) {
      vector.set(client, acknowledged);
      any = true;
    } else if (acknowledged === undefined && held > 0 && state > held) {
      vector.set(client, 0);
      any = true;
    } else {
      vector.set(client, state);
    }
  }
  if (!any) return null;
  return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(vector));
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

/**
 * Watches `provider` for the server's sync step 1 and, right after the
 * provider answers it, sends the items {@link unverifiedUpdate} finds.
 * Returns the stop.
 */
export function verifyOnSync(
  provider: HocuspocusProvider,
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
): () => void {
  const onMessage = ({ event }: { event: MessageEvent }) => {
    const server = serverStateVector(event.data);
    if (!server) return;
    // The provider sends its sync step 2 right after this event.
    queueMicrotask(() => {
      const update = unverifiedUpdate(doc, server, clocks);
      if (!update || !provider.isAttached) return;
      provider.incrementUnsyncedChanges();
      provider.send(UpdateFrame as never, {
        documentName: provider.effectiveName,
        update,
      });
    });
  };
  const onAcknowledged = ({ number }: { number: number }) => {
    if (number === 0 && provider.isSynced) acknowledge(doc, clocks);
  };
  provider.on("message", onMessage);
  provider.on("unsyncedChanges", onAcknowledged);
  return () => {
    provider.off("message", onMessage);
    provider.off("unsyncedChanges", onAcknowledged);
  };
}
