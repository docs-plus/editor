import * as Y from "yjs";

/**
 * Clock the server last acknowledged, per client id this session wrote,
 * and per id an earlier page load on this device wrote ({@link inherited}).
 * A given-up id (`overlap-recovery.ts`) holds `Number.MAX_SAFE_INTEGER`.
 */
export type AcknowledgedClocks = Map<number, number>;

/** A given-up id's clock: nothing under it is this session's any more. */
export const GIVEN_UP = Number.MAX_SAFE_INTEGER;

/**
 * Per map, the ids it took in from the device copy rather than wrote:
 * another open tab may still write under one, so recovery re-issues them
 * only when no live session shows them (`overlap-recovery.ts`).
 */
const inheritedIds = new WeakMap<AcknowledgedClocks, Set<number>>();

/** Whether `client` came from an earlier page load's stored clocks. */
export const inherited = (clocks: AcknowledgedClocks, client: number) =>
  inheritedIds.get(clocks)?.has(client) ?? false;

/**
 * The session's side of the stored client clocks (#422): what it saves
 * with the device copy (the ids it wrote under, its own first, plus those
 * it took in) and how it takes them in when the copy is restored, before
 * the provider attaches. Its own id counts once it wrote under it, from
 * clock 0 until the server acknowledges any of it.
 */
export function deviceClocks(doc: Y.Doc, clocks: AcknowledgedClocks) {
  return {
    saved(): [client: number, clock: number][] {
      const saved: [number, number][] = [];
      if (Y.getState(doc.store, doc.clientID) > 0)
        saved.push([doc.clientID, clocks.get(doc.clientID) ?? 0]);
      for (const entry of clocks)
        if (entry[0] !== doc.clientID) saved.push(entry);
      return saved;
    },
    restore(stored: readonly (readonly [number, number])[]): void {
      const ids = inheritedIds.get(clocks) ?? new Set<number>();
      for (const [client, clock] of stored) {
        if (client === doc.clientID || clocks.has(client)) continue;
        clocks.set(client, clock);
        ids.add(client);
      }
      inheritedIds.set(clocks, ids);
    },
  };
}

/**
 * After every acknowledgement: what the server now holds of `doc`'s own
 * id, and of the ids it took in from the device copy (its sync step 2 and
 * re-send carried everything it holds of them).
 */
export function acknowledge(doc: Y.Doc, clocks: AcknowledgedClocks): void {
  clocks.set(doc.clientID, Y.getState(doc.store, doc.clientID));
  for (const client of inheritedIds.get(clocks) ?? []) {
    if ((clocks.get(client) ?? GIVEN_UP) < GIVEN_UP)
      clocks.set(client, Y.getState(doc.store, client));
  }
}
