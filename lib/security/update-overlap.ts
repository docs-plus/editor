import * as Y from "yjs";

/**
 * Overlap between an incoming update and what the server already holds for
 * the same client: its integrated structs and the structs Yjs keeps pending
 * (`store.pendingStructs`, waiting for an id from another client).
 *
 * Yjs settles an overlap by slicing, never by comparing: `integrate(offset)`
 * keeps the incoming item's own parent next to the server's struct at the
 * cut, and `mergeUpdates` (which `encodeStateAsUpdate` runs over the pending
 * structs, so every fresh client's sync step 2 and every store) re-anchors
 * the slice it cuts after the clock before the cut, dropping its parent.
 * Two structs a client wrote at the same clocks with different placements
 * therefore put content where neither was checked: an attacker's item,
 * pending forever on a parent nobody sends, lands at another person's map
 * key or as loose text in the editor fragment for fresh clients only, while
 * the live document stays clean.
 *
 * An honest client never writes two placements for one clock. Its re-sends
 * (a reconnect while the server holds its update pending, a race between a
 * live update and sync step 2, merged offline updates) repeat the same item
 * chain, perhaps cut at other clocks, and content it deleted since may come
 * back as deleted content. So an overlap is allowed when both sides place
 * every shared clock the same way, and for pending structs (which Yjs may
 * still integrate either way) also hold the same content there, deleted
 * content matching anything. A refusal closes with `schema_rejected`, which
 * stops the client's sync until it reloads (`STOP_SYNC_CLOSE_REASONS`), so
 * the rule must never refuse an honest re-send it can let through.
 */

type Raw = Y.Item | Y.GC;

/** Where the item holding clock `clock` is anchored, as Yjs encodes it. */
type Anchor = {
  origin: Y.ID | null;
  right: Y.ID | null;
  /** A root name, or the id of the item holding a nested type. */
  parent: string | Y.ID | null;
  sub: string | null;
};

const sameId = (a: Y.ID | null, b: Y.ID | null) =>
  a === null || b === null ? a === b : Y.compareIDs(a, b);

function sameAnchor(a: Anchor, b: Anchor): boolean {
  if (!sameId(a.origin, b.origin) || !sameId(a.right, b.right)) return false;
  // With an origin, the parent is the origin's: Yjs encodes none.
  if (a.origin !== null || a.right !== null) return true;
  if (a.sub !== b.sub) return false;
  if (typeof a.parent === "string" || typeof b.parent === "string")
    return a.parent === b.parent;
  return sameId(a.parent, b.parent);
}

/** The anchor of `item` at `clock`, inside it: a cut there anchors left. */
function anchorAt(item: Y.Item, clock: number, parent: Anchor["parent"]) {
  if (clock === item.id.clock)
    return {
      origin: item.origin,
      right: item.rightOrigin,
      parent,
      sub: item.parentSub,
    };
  return {
    origin: Y.createID(item.id.client, clock - 1),
    right: item.rightOrigin,
    parent: null,
    sub: null,
  };
}

/** A decoded (not integrated) item's parent, as encoded. */
const encodedParent = (item: Y.Item): Anchor["parent"] =>
  (item.parent as unknown as string | Y.ID | null) ?? null;

/** An integrated item's parent, in the form an update encodes it. */
function integratedParent(item: Y.Item): Anchor["parent"] {
  const parent = item.parent;
  if (!(parent instanceof Y.AbstractType)) return null;
  if (parent._item !== null) return parent._item.id;
  return Y.findRootTypeKey(parent);
}

/** The bytes of `item`'s content over `[from, to)` (absolute clocks). */
function contentBytes(item: Y.Item, from: number, to: number): Uint8Array {
  let content = item.content;
  const start = from - item.id.clock;
  const end = to - item.id.clock;
  if (start > 0 || end < item.length) {
    content = content.copy();
    if (start > 0) content = content.splice(start);
    if (end - start < content.getLength()) content.splice(end - start);
  }
  const encoder = new Y.UpdateEncoderV1();
  content.write(encoder, 0);
  return encoder.toUint8Array();
}

function sameContent(a: Y.Item, b: Y.Item, from: number, to: number) {
  if (
    a.content instanceof Y.ContentDeleted ||
    b.content instanceof Y.ContentDeleted
  )
    return true;
  if (a.content.constructor !== b.content.constructor) return false;
  const left = contentBytes(a, from, to);
  const right = contentBytes(b, from, to);
  return (
    left.length === right.length && left.every((byte, i) => byte === right[i])
  );
}

/** The pending structs per client, decoded once per pending update. */
const pendingCache = new WeakMap<Uint8Array, Map<number, Raw[]>>();

function pendingByClient(document: Y.Doc): Map<number, Raw[]> | null {
  const pending = document.store.pendingStructs;
  if (!pending) return null;
  let byClient = pendingCache.get(pending.update);
  if (!byClient) {
    byClient = new Map();
    // Yjs keeps pending structs in the V2 encoding.
    for (const struct of Y.decodeUpdateV2(pending.update).structs) {
      if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
      const list = byClient.get(struct.id.client) ?? [];
      list.push(struct);
      byClient.set(struct.id.client, list);
    }
    pendingCache.set(pending.update, byClient);
  }
  return byClient;
}

/** The ids an item references, as encoded. */
const referencedIds = (item: Y.Item): Y.ID[] =>
  [item.origin, item.rightOrigin, item.parent].filter(
    (id): id is Y.ID => id instanceof Y.ID,
  );

/** Every id `item` references is below its client's state on the server. */
const referencesHeld = (item: Y.Item, document: Y.Doc) =>
  referencedIds(item).every(
    (id) => id.clock < Y.getState(document.store, id.client),
  );

/**
 * Whether Yjs collects `item` whole on arrival: its origin, right origin
 * or parent item is a collected struct on the server (`getMissing` then
 * drops its parent, and it integrates as GC).
 */
function anchoredOnCollected(item: Y.Item, document: Y.Doc): boolean {
  return referencedIds(item).some((id) => {
    try {
      return Y.getItem(document.store, id) instanceof Y.GC;
    } catch {
      return false;
    }
  });
}

/** Whether `incoming` agrees with the server's integrated structs. */
function agreesWithIntegrated(
  incoming: Y.Item,
  document: Y.Doc,
  state: number,
): boolean {
  const { client, clock } = incoming.id;
  const end = clock + incoming.length;
  const structs = document.store.clients.get(client);
  if (!structs) return true;
  const shared = Math.min(end, state);
  for (
    let index = Y.findIndexSS(structs, clock);
    index < structs.length;
    index++
  ) {
    const server = structs[index];
    if (server.id.clock >= shared) break;
    const at = Math.max(clock, server.id.clock);
    // Collected: no anchor to compare. An honest re-send lands here when
    // the server collected what the client sent before (its sync step 2
    // racing a delete, or a restart that lost updates). It passes when
    // every id it references is held, so Yjs never holds it pending, and
    // either it repeats held clocks only (Yjs skips it) or its own anchor
    // is collected too (Yjs collects it whole). Anything else would wait
    // pending while `mergeUpdates` drops the covered part for fresh
    // clients, or integrate its remainder next to a collected struct.
    if (!(server instanceof Y.Item)) {
      if (
        referencesHeld(incoming, document) &&
        (end <= state || anchoredOnCollected(incoming, document))
      )
        continue;
      return false;
    }
    if (
      !sameAnchor(
        anchorAt(incoming, at, encodedParent(incoming)),
        anchorAt(server, at, integratedParent(server)),
      )
    )
      return false;
  }
  return true;
}

/** Whether `incoming` agrees with the structs Yjs holds pending. */
function agreesWithPending(incoming: Raw, pending: readonly Raw[]): boolean {
  const { clock } = incoming.id;
  const end = clock + incoming.length;
  for (const held of pending) {
    const from = Math.max(clock, held.id.clock);
    const to = Math.min(end, held.id.clock + held.length);
    if (from >= to) continue;
    // Collected against pending: refused, even from an honest client (a
    // restart that lost updates, then one client re-sends a run another
    // collected), since letting it through breaks what fresh clients see.
    // `schema_rejected` stops that client's sync until it reloads.
    if (incoming instanceof Y.GC || held instanceof Y.GC) {
      if (incoming instanceof Y.GC && held instanceof Y.GC) continue;
      return false;
    }
    if (
      !sameAnchor(
        anchorAt(incoming, from, encodedParent(incoming)),
        anchorAt(held, from, encodedParent(held)),
      ) ||
      !sameContent(incoming, held, from, to)
    )
      return false;
  }
  return true;
}

/**
 * Whether any struct of a decoded update rewrites clocks the server already
 * holds, integrated or pending, with another placement (or, pending, other
 * content). Costs a state lookup per struct; the pending structs are
 * decoded only while some are held, once per change.
 */
export function hasConflictingOverlap(
  structs: readonly unknown[],
  document: Y.Doc,
): boolean {
  const pending = pendingByClient(document);
  for (const struct of structs) {
    if (!(struct instanceof Y.Item || struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    const state = Y.getState(document.store, client);
    if (
      clock < state &&
      struct instanceof Y.Item &&
      !agreesWithIntegrated(struct, document, state)
    )
      return true;
    const held = pending?.get(client);
    if (held && !agreesWithPending(struct, held)) return true;
  }
  return false;
}
