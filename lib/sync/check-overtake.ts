import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

import { parseSyncCheck } from "@/lib/sync/sync-check";

/**
 * Telling at once that a server ignores sync checks (#464).
 *
 * A Hocus older than #434 reads a sync check and answers nothing. Waiting
 * for the echo to time out takes minutes (`overlap-verify.ts`). This is the
 * cheaper sign. A Hocuspocus 4 `Connection` handles one document's frames
 * in arrival order, one at a time, and a current Hocus sends the echo from
 * the check's own `beforeHandleMessage` (`hocus-document-guard.ts`), before
 * it reads the next frame. So on a current Hocus a check's echo reaches the
 * session before the acknowledgement of any frame sent after the check. If
 * such an acknowledgement comes first, the server read the check and
 * ignored it.
 *
 * Acknowledgements carry no id, so this counts them. Every sync step 2 and
 * every update the session sends gets exactly one acknowledgement, or none
 * if the server closes the document first (and then nothing after it
 * either). Sync step 1, awareness, stateless, auth and close frames get
 * none. A session counts, per socket, the frames still owed an
 * acknowledgement ({@link CheckOvertake.owed}); the count may run high and
 * never low, and is unknown (nothing is watched) where it can't be kept
 * that way. Then, once as many acknowledgements as were owed when the
 * check went out have come, the next one answers a frame sent after it.
 *
 * Why the count never runs low:
 *
 * - Frames are counted as the provider hands them to the socket, from its
 *   `outgoingMessage` event, and its replies to the server's sync step 1
 *   as that step arrives. A frame that is never sent, or never answered,
 *   only leaves the count high.
 * - Frames queued while the socket was down go out after the next one
 *   opens. They are read from the socket's queue as it opens.
 * - The provider routes acknowledgements by document name, not by session,
 *   so one meant for an earlier session of the same document on the same
 *   socket (released with acknowledgements still on their way, then opened
 *   again) reaches the new one (#494 review). So a session counts only on
 *   a socket it was waiting for: the session was set up and its provider
 *   attached before that socket opened (when the session started, or
 *   since it saw the previous socket close), and the `open` came from the
 *   socket opening, not from an attach to a socket already open. Then
 *   it was the document's provider from the socket's first frame, and any
 *   earlier session's frames for the document were still in the socket's
 *   queue, which it counts. A session that joins a socket already open
 *   doesn't count on it at all, even if it was set up before that socket
 *   opened: the slow sign applies there. A Hocus rolled back alone drops
 *   every socket, so only sessions attached across that reconnect get the
 *   fast sign; every document opened later on that socket waits for the
 *   slow one.
 * - A detach and attach of the same session on the same socket keeps its
 *   count: its old connection's acknowledgements can still arrive after
 *   the new `open`, and they are for frames it counted. The old socket
 *   delivers nothing after its close.
 * - More acknowledgements than frames counted means the count is wrong.
 *   The socket stops counting until the next socket.
 *
 * What it relies on, and why each holds on a current Hocus (the runbook,
 * `docs/operations/abuse-guardrails-runbook.md`, repeats this):
 *
 * - Only this client's frames are acknowledged to it. Hocuspocus sends a
 *   sync status only to the connection whose frame it applied. Redis and
 *   direct connections send none, and a peer can't put one into a frame
 *   the server builds.
 * - The echo and the later acknowledgement come from the same connection.
 *   Within one `open`, frames go to the connection that took its auth.
 *   Frames that reach a connection already closed by the provider's own
 *   close frame are answered after that connection's close message, which
 *   ends the session's watch.
 * - The first check on a connection is always echoed. The guard drops only
 *   malformed checks (never the session's) and checks past its per-minute
 *   limit per connection, and the first is never past it, unless checks
 *   sent before the `open` are still queued on the socket: then nothing is
 *   watched on that socket. A later check is watched only until the first
 *   echo, which on a current Hocus comes before any later answer.
 * - Flushing the document before the echo (#472) only sends broadcasts,
 *   synchronously, before the echo. Awareness frames are never counted.
 *
 * A server that echoes slowly still echoes before it answers later frames,
 * so it never looks like one that ignores checks.
 */

const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const MESSAGE_STATELESS = 5;

/**
 * An update with nothing in it. The server applies it (a no-op, which
 * neither broadcasts nor stores anything) and acknowledges it: the frame
 * sent right after a watched check, so an idle session gets its answer.
 * The guard lets it through before any check (`EMPTY_UPDATE_BYTES` in
 * `hocus-document-guard.ts`); a unit test keeps the two in step.
 */
export const EMPTY_UPDATE = new Uint8Array([0, 0]);

/** What the server does with a frame a session sends. */
type FrameKind = "answered" | "check" | "other";

/**
 * Whether the server acknowledges `bytes` (a sync step 2 or an update),
 * echoes it (a sync check), or neither; null for another document's frame.
 * A frame that doesn't decode counts as answered, so the count runs high.
 */
export function frameKind(bytes: Uint8Array, name: string): FrameKind | null {
  try {
    const decoder = decoding.createDecoder(bytes);
    if (decoding.readVarString(decoder) !== name) return null;
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC)
      return decoding.readVarUint(decoder) === SYNC_STEP_1
        ? "other"
        : "answered";
    if (type !== MESSAGE_STATELESS) return "other";
    return parseSyncCheck(decoding.readVarString(decoder)) === false
      ? "other"
      : "check";
  } catch {
    return "answered";
  }
}

/**
 * Frames for `name` in a socket's send queue that the server will
 * acknowledge. Null when the queue can't be read, or holds a sync check:
 * that check would count against the new connection's rate limit.
 */
export function queuedAnswers(queue: unknown, name: string): number | null {
  if (!Array.isArray(queue)) return null;
  let answers = 0;
  for (const frame of queue) {
    if (!(frame instanceof Uint8Array)) return null;
    const kind = frameKind(frame, name);
    if (kind === "check") return null;
    if (kind === "answered") answers += 1;
  }
  return answers;
}

/** A provider message's encoder, as its `outgoingMessage` event carries it. */
type Sent = { encoder?: encoding.Encoder };

/**
 * A frame's start without copying it: its first buffer. A start split
 * across buffers doesn't decode, and counts as answered.
 */
function head(encoder: encoding.Encoder): Uint8Array {
  return encoder.bufs.length > 0
    ? encoder.bufs[0]
    : encoder.cbuf.subarray(0, encoder.cpos);
}

/**
 * The acknowledgement count of one session's frames, per socket, and the
 * check it watches. See the top of this file.
 */
export class CheckOvertake {
  /** Frames on this socket the server may still acknowledge; null: unknown. */
  private owed: number | null = null;
  /** The socket {@link owed} counts on. */
  private socket: unknown = null;
  /** Attached while no socket was open: the next one is counted from its start. */
  private waiting = false;
  /** The watched check, and how many acknowledgements were owed before it. */
  private watched: { nonce: string; before: number } | null = null;

  /** The session is set up and no socket is open: it waits for the next. */
  awaitSocket(): void {
    this.waiting = true;
  }

  /**
   * A connection opened on `socket` (undefined when the provider has none to
   * read). `attached`: the provider was attached as the socket opened; false
   * when the `open` comes from attaching to a socket already open
   * (HocuspocusProvider's `attach()` hands it the socket's `open` before it
   * marks itself attached). A socket the session waited for, with its
   * provider attached, starts from what its queue holds (`queued`); one it
   * joined already open is unknown.
   */
  opened(
    socket: unknown,
    queued: () => number | null,
    attached: boolean,
  ): void {
    this.watched = null;
    if (socket != null && socket === this.socket) return;
    this.socket = socket;
    this.owed = socket != null && this.waiting && attached ? queued() : null;
    this.waiting = false;
  }

  /** The provider handed `message` to the socket. */
  sent(message: Sent, name: string): void {
    const { encoder } = message;
    if (this.owed === null || !encoder) return;
    // A reply to the server's sync step 1 carries no encoder of its own
    // (HocuspocusProvider's `MessageReceiver` sends it as a bare
    // `OutgoingMessage`): counted by `replying` as that step arrives. If a
    // provider ever emitted the real encoder, the reply would count twice,
    // which only runs high: safe.
    if (encoding.length(encoder) === 0) return;
    if (frameKind(head(encoder), name) === "answered") this.owed += 1;
  }

  /** The server's sync step 1 arrived: the provider answers with its step 2. */
  replying(): void {
    if (this.owed !== null) this.owed += 1;
  }

  /**
   * A check went out, with no echo on the connection yet: watched, if the
   * count is known. Returns whether it is, so the caller sends a frame after
   * it ({@link EMPTY_UPDATE}).
   */
  watch(nonce: string): boolean {
    if (this.owed === null) return false;
    this.watched = { nonce, before: this.owed };
    return true;
  }

  /**
   * An acknowledgement arrived. True when it answers a frame sent after the
   * watched check, whose echo hasn't come: the server ignores checks.
   */
  acknowledged(): boolean {
    if (this.owed === null) return false;
    if (this.owed === 0) {
      // More acknowledgements than frames: the count is off on this socket.
      this.owed = null;
      this.watched = null;
      return false;
    }
    this.owed -= 1;
    if (!this.watched) return false;
    if (this.watched.before > 0) {
      this.watched.before -= 1;
      return false;
    }
    this.watched = null;
    return true;
  }

  /** An echo came, the session fell back, or the connection closed. */
  stop(): void {
    this.watched = null;
  }
}
