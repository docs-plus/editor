import * as Y from "yjs";

import { GIVEN_UP } from "@/lib/offline/local-doc-store";
import type { AcknowledgedClocks } from "@/lib/sync/acknowledged-clocks";
import type { OverlapHint } from "@/lib/sync/overlap-hint";

/**
 * Clocks a session handed to an open socket, per client id (#442).
 *
 * Client ids aren't authenticated, so while a person is away someone can
 * write at their next clocks with their exact placement and delete it in
 * the same update. The server can't compare deleted content, so the
 * person's reconnect re-send passes as a repeat, and the deletes held over
 * it (`held-deletes.ts`) apply: their offline text is gone. The re-send
 * and its check can't tell that from an honest frame that landed before
 * the socket dropped.
 *
 * What can: a clock nobody could have seen. A session's frames reach peers
 * only through an open socket, so the server can't honestly hold its
 * clocks past the highest one it ever handed to one. HocuspocusProvider
 * queues the frames made offline and flushes them when the socket gets
 * its first message (any document's; it emits `connect` right before),
 * after the session's sync step 1 went out, and Hocus handles a
 * connection's frames in order, so the server's sync step 1 doesn't hold
 * them yet. The bound for that sync step 1 is therefore what
 * was sent when the connection opened ({@link opened}).
 *
 * Under-counting a clock is what would cost an honest person something
 * (their own landed text re-issued, a peer's delete of it undone), so
 * everything counts as sent as soon as it might be: the document's own id
 * after every transaction while the socket is open ({@link wrote}), and
 * the whole document once the socket flushes its queue ({@link flushed}). Over-counting only
 * leaves a squat to the re-send's check, as before #442.
 *
 * Ids taken in from the device copy after a reload or a discarded tab
 * start from what any session on the device recorded sending
 * (`sent-record.ts`, via {@link SentClocks.seed}); without a record they
 * have no bound. Every bound also counts what other tabs recorded sending
 * ({@link SentClocks.recorded}), the owner as it sends and a tab relaying
 * the copy's text once the server echoed it ({@link SentClocks.relaying}). Not
 * caught: a plant over frames that were in flight when the socket dropped
 * (they were sent), which still relies on the re-send and its check.
 */
export class SentClocks {
  /** The highest clock of each client handed to an open socket. */
  private readonly sent = new Map<number, number>();
  /** What had been sent when the current connection opened, until read. */
  private atOpen: Map<number, number> | null = null;
  /**
   * Told whenever the count may rise, with the ids it touched (all of them
   * when omitted): the device's synchronous record (`sent-record.ts`),
   * written before the provider sends the frame.
   */
  onSent: (clients?: readonly number[]) => void = () => {};
  /**
   * Each id's record on this device (`sent-record.ts`), read in one pass:
   * every session's (`all`), and every other session's (`others`).
   */
  recorded: () => Records = () => ({ all: new Map(), others: new Map() });
  /** Whether this session owns `client` (`ownsClientId`): it records it as it sends. */
  owns: (client: number) => boolean = () => true;
  /**
   * Told when the server echoed a sync step 2 that relayed ids this
   * session doesn't own ({@link relaying}): their record rises to these.
   */
  onRelayed: (clocks: ReadonlyMap<number, number>) => void = () => {};

  constructor(private readonly doc: Y.Doc) {}

  /** A connection opened: keeps what was sent before it, for its first sync. */
  opened(): void {
    this.atOpen = new Map(this.sent);
  }

  /** The socket flushed its offline queue (`connect`, or this document's first frame). */
  flushed(): void {
    for (const client of this.doc.store.clients.keys()) this.raise(client);
    this.raise(this.doc.clientID);
    this.onSent();
  }

  /**
   * An id taken in from the device copy, with what the earlier page load
   * recorded it sent (`sent-record.ts`): before the first connection.
   */
  seed(client: number, clock: number): void {
    if (clock > (this.sent.get(client) ?? -1)) this.sent.set(client, clock);
  }

  /** What `client` handed to an open socket, if anything counted it yet. */
  get(client: number): number | undefined {
    return this.sent.get(client);
  }

  /**
   * A transaction while the socket is open: the provider sent it as it
   * was, and the document's id (also one Yjs or a re-issue just moved it
   * to, which has sent nothing yet) has nothing unsent.
   */
  wrote(): void {
    this.raise(this.doc.clientID);
    this.onSent([this.doc.clientID]);
  }

  /**
   * A transaction of the server's: what it wrote under `clients` (the ids
   * this session owns) came from the server, so it holds it. A squat Yjs
   * integrated past the session's own clocks is someone else's text, never
   * the session's to re-issue.
   */
  received(clients: Iterable<number>): void {
    for (const client of clients) if (this.sent.has(client)) this.raise(client);
  }

  /**
   * The bound for the server's sync step 1 being read: what was sent when
   * the connection opened, for its first; everything sent since, for a
   * sync again on the same connection. Raised to what other sessions on
   * this device recorded sending ({@link recorded}): text of this
   * session's that another tab relayed reached the server honestly.
   */
  take({ others }: Records = this.recorded()): ReadonlyMap<number, number> {
    const bound = new Map(this.atOpen ?? this.sent);
    this.atOpen = null;
    for (const [client, clock] of bound) {
      const other = others.get(client);
      if (other !== undefined && other > clock) bound.set(client, other);
    }
    return bound;
  }

  /**
   * The ids this session doesn't own whose text its sync step 2 carries
   * to the server (`server`, the server's sync step 1), each with the
   * clock it reaches: another tab's offline text restored from the device
   * copy. Only where the server holds nothing past the id's record, so the
   * range the record covers stays unbroken: past it someone else wrote
   * (a plant at the owner's offline clocks), and recording the relay would
   * hide that from the owner's check. Counted only once the server echoes
   * the check after it, and only if no frame naming the id came in before
   * that (a plant landing while the step 2 was on its way).
   */
  relaying(
    server: ReadonlyMap<number, number>,
    { all }: Records = this.recorded(),
  ): Map<number, number> {
    const relayed = new Map<number, number>();
    for (const client of this.doc.store.clients.keys()) {
      if (client === this.doc.clientID || this.owns(client)) continue;
      const recorded = all.get(client);
      const state = Y.getState(this.doc.store, client);
      const held = server.get(client) ?? 0;
      if (recorded !== undefined && held <= recorded && state > recorded)
        relayed.set(client, state);
    }
    return relayed;
  }

  private raise(client: number): void {
    const state = Y.getState(this.doc.store, client);
    const sent = this.sent.get(client);
    if (sent === undefined || state > sent) this.sent.set(client, state);
  }
}

/** Each id's record on this device, read in one pass (`readSentClocks`). */
export type Records = {
  /** Every session's. */
  all: ReadonlyMap<number, number>;
  /** Every session's but this one's own keys. */
  others: ReadonlyMap<number, number>;
};

/** Each session's {@link SentClocks}, by its acknowledged clocks. */
const bySession = new WeakMap<AcknowledgedClocks, SentClocks>();

/** Registers `sent` as the session's with `clocks` (`verifyOnSync`). */
export const registerSentClocks = (
  clocks: AcknowledgedClocks,
  sent: SentClocks,
) => bySession.set(clocks, sent);

/** The session's {@link SentClocks}, when its `verifyOnSync` keeps one. */
export const sentClocksOf = (clocks: AcknowledgedClocks) =>
  bySession.get(clocks);

/**
 * The ids this session wrote under whose clocks the server holds past
 * anything it sent (`sent`, from {@link SentClocks.take}), each as the
 * hint to re-issue it from: its last acknowledged clock. No peer could have
 * seen those clocks, so someone else wrote there, and every unacknowledged
 * clock of that id is suspect: a squat starts where the server's copy of
 * it ended, which can be before frames lost in flight. Only clocks the
 * session holds count: a squat past them takes nothing of its own.
 */
export function unsentHeld(
  doc: Y.Doc,
  server: ReadonlyMap<number, number>,
  clocks: AcknowledgedClocks,
  sent: ReadonlyMap<number, number>,
): OverlapHint[] {
  const hints: OverlapHint[] = [];
  for (const [client, bound] of sent) {
    const acknowledged =
      clocks.get(client) ?? (client === doc.clientID ? 0 : undefined);
    if (acknowledged === undefined || acknowledged >= GIVEN_UP) continue;
    const held = Math.min(
      server.get(client) ?? 0,
      Y.getState(doc.store, client),
    );
    if (held > Math.max(acknowledged, bound))
      hints.push({ client, clock: acknowledged });
  }
  return hints;
}
