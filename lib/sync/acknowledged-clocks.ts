import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  type ClientClocks,
  type ClientClocksBinding,
  GIVEN_UP,
} from "@/lib/offline/local-doc-store";
import {
  absorbSentClocks,
  forgetSentClocks,
  readSentClocks,
  sentClockWriters,
  writeSentClock,
} from "@/lib/offline/sent-record";
import type { ClientLocks } from "@/lib/sync/client-locks";
import { sentClocksOf } from "@/lib/sync/sent-clocks";

/**
 * Clock the server last acknowledged, per client id this session owns: the
 * ids it wrote under, and the ids an earlier page load on this device wrote
 * that it took in from the device copy (#422). A given-up id
 * (`overlap-recovery.ts`) holds {@link GIVEN_UP}.
 */
export type AcknowledgedClocks = Map<number, number>;

/** What a session restored from the device copy keeps beside its clocks. */
type DeviceSide = {
  locks: ClientLocks;
  /** Ids taken in from the copy, in their stored order. */
  restored: Set<number>;
  /**
   * Ids from the copy another session on this device holds: it re-sends
   * and re-issues them, so this one leaves them alone.
   */
  elsewhere: Set<number>;
  /** Without Web Locks: hinted ids no live session shows in awareness. */
  adopted: Set<number>;
  /** Every id the copy stored, taken in or not (#428). */
  stored: Set<number>;
  /** Asks the device copy for a save (the clocks moved). */
  changed: () => void;
};

const sides = new WeakMap<AcknowledgedClocks, DeviceSide>();

const isOwned = (clock: number | undefined) =>
  clock !== undefined && clock < GIVEN_UP;

/**
 * Whether this session owns `client`'s clocks, to re-send and re-issue: an
 * id it wrote under or took in (and hasn't given up), or one whose device
 * lock it holds (without Web Locks: one it adopted, {@link claimClientId}).
 */
export function ownsClientId(
  clocks: AcknowledgedClocks,
  client: number,
): boolean {
  const side = sides.get(clocks);
  return (
    isOwned(clocks.get(client)) ||
    !!side?.locks.holds(client) ||
    !!side?.adopted.has(client)
  );
}

/**
 * Whether this session or the device copy it restored ever wrote under
 * `client`: its own id, an id it holds clocks for (written, taken in or
 * given up), or an id the copy stored (#428). Copies saved before #422
 * stored none.
 */
export const knownClientId = (
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
  client: number,
): boolean =>
  client === doc.clientID ||
  clocks.has(client) ||
  (sides.get(clocks)?.stored.has(client) ?? false);

/** Whether this session took `client` in from the device copy (#422). */
export const restoredClientId = (clocks: AcknowledgedClocks, client: number) =>
  sides.get(clocks)?.restored.has(client) ?? false;

/** Whether another session on this device owns `client` (#422). */
export const heldElsewhere = (clocks: AcknowledgedClocks, client: number) =>
  sides.get(clocks)?.elsewhere.has(client) ?? false;

/**
 * Before re-issuing an id the server hinted that this session doesn't own
 * yet (an earlier page load's): takes its device lock. When another
 * session holds it, the id is left to that session and not re-sent from
 * here again.
 *
 * Without Web Locks, the rule from before #422: the id is this session's
 * unless a live session shows it in `awareness`. The provider clears other
 * clients' awareness before the refusal's Close arrives, so in practice the
 * id is re-issued, and two tabs restoring one copy at once can both
 * re-issue it, as before #422.
 */
export async function claimClientId(
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
  client: number,
  awareness: Awareness | null = null,
): Promise<boolean> {
  if (client === doc.clientID || ownsClientId(clocks, client)) return true;
  const side = sides.get(clocks);
  if (!side) return false;
  if (side.locks.supported) {
    if (await side.locks.claim(client)) {
      side.elsewhere.delete(client);
      return true;
    }
    // Taken by another session, unless the claim found the lock manager
    // broken (`ClientLocks` then counts it as none).
    if (side.locks.supported) {
      side.elsewhere.add(client);
      return false;
    }
  }
  const shown =
    awareness !== null &&
    client !== awareness.clientID &&
    awareness.getStates().has(client);
  if (!shown) side.adopted.add(client);
  return !shown;
}

/** How long a save waits for its own id's lock before naming it anyway. */
const OWN_LOCK_WAIT_MS = 500;

/**
 * The session's side of the stored client clocks (#422): what it saves
 * with the device copy and how it takes them in when the copy is restored,
 * before the provider attaches.
 *
 * - Saved: the ids it wrote under (its current one first, once it wrote
 *   under it, from clock 0 until the server acknowledges any of it), then
 *   those it took in. Each save first waits (up to {@link OWN_LOCK_WAIT_MS})
 *   for the device lock ({@link ClientLocks}) on the id it writes under.
 * - Restored: an id is taken in only if its device lock is free, so one
 *   session re-sends and re-issues it, however many tabs restore the copy.
 *   Given-up ids are kept as given up.
 * - Without Web Locks nothing is taken in, and nothing is left to another
 *   session: the copy's earlier ids are checked as before #422 (everything
 *   the server holds of one is sent again, and a hint re-issues it unless
 *   awareness shows it), so a squat longer than its offline edits goes
 *   uncaught there.
 * - Sent clocks (#442): what the session handed to an open socket is
 *   recorded synchronously, under a writer of its own (`sent-record.ts`):
 *   its own id on every send, the ids it owns when the socket flushes and
 *   as each save captures the document (0 for the current id before
 *   anything was sent), and another tab's id whose offline text it relayed
 *   from the copy once the server echoed it (`SentClocks.relaying`). An id
 *   taken in starts from the highest any session recorded, so offline
 *   clocks no session sent are re-issued at the first sync
 *   (`sent-clocks.ts`), and every sync counts what other tabs recorded
 *   sending of this session's ids.
 */
export function deviceClocks(
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
  locks: ClientLocks,
): ClientClocksBinding {
  const side: DeviceSide = {
    locks,
    restored: new Set(),
    elsewhere: new Set(),
    adopted: new Set(),
    stored: new Set(),
    changed: () => {},
  };
  sides.set(clocks, side);
  const document = locks.documentName;
  /** This session's records: a writer of its own (never 0, a tombstone's). */
  const writer = ((Math.random() * 0xffff_ffff) >>> 0) + 1;
  /**
   * Whether its writer lock is held: until then (or ever, when it can't
   * be) nothing is written, since a page load folding the keys of writers
   * whose lock is free could race a live one.
   */
  let writing = false;
  if (locks.supported)
    void locks.holdWriter(writer).then((held) => {
      writing = held;
    });
  /** What this session's keys hold, per id: they only ever rise. */
  const written = new Map<number, number>();
  /** What it took over from sessions that are gone, per id. */
  const absorbed = new Map<number, number>();
  const owns = (client: number) =>
    client === doc.clientID || ownsClientId(clocks, client);
  /** Writes `client`'s key at `clock` unless it holds that (`refresh`: anyway). */
  const put = (client: number, clock: number, now: number, refresh = false) => {
    const before = written.get(client);
    if (clock < 0 || (before !== undefined && clock < before)) return;
    if (clock === before && !refresh) return;
    written.set(client, clock);
    writeSentClock(document, client, writer, clock, now);
  };
  /**
   * Records what this session sent under the ids it owns, `clients`
   * (default: all of them, plus the ids it relayed, `refresh` rewriting
   * unchanged ones to keep them from expiring), before anything can
   * depend on it. Ids it doesn't own are recorded only once relayed
   * (`SentClocks.relaying`).
   */
  const record = (clients?: readonly number[], refresh = false) => {
    const sent = sentClocksOf(clocks);
    if (!sent || !writing) return;
    const now = Date.now();
    for (const client of clients ?? [
      doc.clientID,
      ...clocks.keys(),
      ...written.keys(),
    ]) {
      const before = written.get(client) ?? -1;
      if (!owns(client)) {
        if (refresh) put(client, before, now, true);
        continue;
      }
      // Nothing sent yet still bounds the id: a load that never connected.
      const clock = sent.get(client) ?? (client === doc.clientID ? 0 : -1);
      put(client, Math.max(clock, before), now, refresh);
    }
  };
  // `verifyOnSync` registers the session's sent clocks before the device
  // copy binds (`collab-session.ts`), so every send is recorded.
  const sent = sentClocksOf(clocks);
  if (sent) {
    sent.onSent = record;
    sent.owns = owns;
    sent.onRelayed = (relayed) => {
      if (!writing) return;
      const now = Date.now();
      for (const [client, clock] of relayed) put(client, clock, now);
    };
    // Without Web Locks no page load takes an id in: nothing is recorded.
    // Its own keys never count as others': they count this connection's
    // flush; what it took over from sessions that are gone does.
    sent.recorded = () => {
      if (!locks.supported) return { all: new Map(), others: new Map() };
      const records = readSentClocks(document, { except: writer });
      for (const [client, clock] of absorbed)
        if (clock > (records.others.get(client) ?? -1))
          records.others.set(client, clock);
      return records;
    };
  }
  return {
    captured: () => record(undefined, true),
    async saved() {
      const own: [number, number][] = [];
      if (Y.getState(doc.store, doc.clientID) > 0) {
        // Held before this save names it (the save is debounced, so typing
        // never waits for it); a lock request that never settles must not
        // stop the copy being saved.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          locks.claim(doc.clientID),
          new Promise((resolve) => {
            timer = setTimeout(resolve, OWN_LOCK_WAIT_MS);
          }),
        ]);
        clearTimeout(timer);
        own.push([doc.clientID, clocks.get(doc.clientID) ?? 0]);
      }
      for (const [client, clock] of clocks)
        if (client !== doc.clientID && !side.restored.has(client))
          own.push([client, clock]);
      const restored: [number, number][] = [];
      for (const client of side.restored)
        restored.push([client, clocks.get(client) ?? GIVEN_UP]);
      return { own, restored };
    },
    async restore(stored: ClientClocks) {
      for (const [client] of stored) side.stored.add(client);
      if (!locks.supported) return;
      const fresh = stored.filter(
        ([client]) => client !== doc.clientID && !clocks.has(client),
      );
      const claimed = await Promise.all(
        fresh.map(([client, clock]) =>
          clock === GIVEN_UP ? true : locks.claim(client),
        ),
      );
      // A lock manager that rejected the claims: the no-locks rule.
      if (!locks.supported) return;
      // What earlier page loads sent, read once for every id.
      const recorded = readSentClocks(document).all;
      fresh.forEach(([client, clock], index) => {
        if (!claimed[index]) {
          side.elsewhere.add(client);
          return;
        }
        clocks.set(client, clock);
        side.restored.add(client);
        // What the earlier page load sent under it, when it recorded that.
        const sentUnder = recorded.get(client);
        if (sentUnder !== undefined && clock !== GIVEN_UP)
          sentClocksOf(clocks)?.seed(client, sentUnder);
      });
      // Ids the copy no longer names are never taken in again.
      forgetSentClocks(
        (name, client) =>
          name !== document ||
          client === doc.clientID ||
          side.stored.has(client),
      );
      // Sessions that are gone: their keys fold into this one's.
      for (const other of sentClockWriters(document)) {
        if (other === writer || !(await locks.writerGone(other))) continue;
        for (const [client, clock] of absorbSentClocks(
          document,
          other,
          writer,
        )) {
          written.set(client, Math.max(written.get(client) ?? -1, clock));
          absorbed.set(client, Math.max(absorbed.get(client) ?? -1, clock));
        }
      }
    },
    watch(save) {
      side.changed = save;
      return () => {
        if (side.changed === save) side.changed = () => {};
      };
    },
  };
}

/**
 * After every acknowledgement: what the server now holds of `doc`'s own
 * id, and of the ids it took in from the device copy (its sync step 2 and
 * re-send carried everything it holds of them). A move asks the device
 * copy for a save, so a reload doesn't re-send what the server holds.
 *
 * `upTo`: the document's state vector when a sync check was sent
 * (`sync-check.ts`); its echo proves the server holds only that much, so
 * no clock moves past it, nor back.
 */
export function acknowledge(
  doc: Y.Doc,
  clocks: AcknowledgedClocks,
  upTo?: ReadonlyMap<number, number>,
): void {
  const side = sides.get(clocks);
  let moved = false;
  const advance = (client: number) => {
    const previous = clocks.get(client) ?? 0;
    let state = Y.getState(doc.store, client);
    if (upTo)
      state = Math.max(previous, Math.min(state, upTo.get(client) ?? 0));
    if (state !== previous) moved = true;
    clocks.set(client, state);
  };
  advance(doc.clientID);
  for (const client of side?.restored ?? [])
    if (isOwned(clocks.get(client))) advance(client);
  if (moved) side?.changed();
}
