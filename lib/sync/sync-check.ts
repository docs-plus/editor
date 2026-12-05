/**
 * A sync check (#428): a stateless marker a session sends right after a
 * sync's frames, which Hocus echoes back to that connection only. The echo
 * proves the server applied every frame the session sent before it.
 *
 * Why the echo can say that: a Hocuspocus 4 `Connection` handles one
 * document's frames strictly in arrival order. `handleMessage` queues each
 * frame, and `processMessages` takes them one at a time, awaiting
 * `beforeHandleMessage` and then the frame's whole `MessageReceiver.apply`
 * (which sends its acknowledgement) before it reads the next frame. A
 * refusal throws from `beforeHandleMessage`, which closes the document and
 * empties the queue, so a marker behind a refused frame is never read.
 * Frames that arrive before the connection is set up wait in
 * `ClientConnection`'s per-document queue and are replayed in order. The
 * guard echoes from its own `beforeHandleMessage` (`hocus-document-guard.ts`),
 * so the echo goes out after every earlier frame's acknowledgement and
 * before any later frame is read. `tests/unit/scripts/hocus-sync-check.test.ts`
 * checks this against a real Hocus.
 *
 * The provider's own count can't say the same: HocuspocusProvider resets
 * `unsyncedChanges` to 1 on every open, and the frames queued while offline
 * are sent after that reset, so their acknowledgements bring the count to
 * 0 while later frames are still in flight.
 *
 * Plain strings, not JSON: the server reads one before Hocuspocus does, on
 * every stateless frame, so it stays a prefix check and a short regex.
 * Shared by the server (parse, echo) and the web clients (send, parse).
 */

const CHECK = "tinydocy:sync_check:";
const CHECKED = "tinydocy:sync_checked:";

/** A nonce: 16 to 64 URL-safe characters. */
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

/** The longest payload either message can have. */
export const SYNC_CHECK_MAX_PAYLOAD = CHECKED.length + 64;

/** A fresh nonce: 128 random bits as hex. Works outside secure contexts. */
export function syncCheckNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export const encodeSyncCheck = (nonce: string) => CHECK + nonce;

export const encodeSyncChecked = (nonce: string) => CHECKED + nonce;

/**
 * A sync check's nonce; `false` for a payload that isn't one; `null` for
 * one that claims to be but is malformed (too long, or a bad nonce).
 */
export function parseSyncCheck(payload: string): string | null | false {
  if (!payload.startsWith(CHECK)) return false;
  if (payload.length > SYNC_CHECK_MAX_PAYLOAD) return null;
  const nonce = payload.slice(CHECK.length);
  return NONCE.test(nonce) ? nonce : null;
}

/** An echo's nonce, or null for any other payload. */
export function parseSyncChecked(payload: string): string | null {
  if (!payload.startsWith(CHECKED)) return null;
  if (payload.length > SYNC_CHECK_MAX_PAYLOAD) return null;
  const nonce = payload.slice(CHECKED.length);
  return NONCE.test(nonce) ? nonce : null;
}
