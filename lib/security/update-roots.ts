/**
 * Where the items of a Yjs update land, before it is applied (comments
 * design §7.1–§7.3): each item's top-level root, whether it sits directly
 * in that root, and its map key. Pure Yjs, no Hocuspocus: the document
 * guard, the comments validator (`lib/comments/validate.ts`) and its tests
 * share it.
 */
import * as decoding from "lib0/decoding";
import * as Y from "yjs";

/**
 * Where an item lands: the name of its top-level type (`null`: nowhere,
 * Yjs will discard it; `undefined`: not known yet, its origin is in
 * neither the update nor the server's document), whether it sits directly
 * in that root rather than inside a nested type, and for a direct child its
 * map key: `null` in a list or inside a nested type (an element's
 * attributes are map entries of the element, never of a root), and
 * `undefined` only when the item could still be a root map's direct value
 * (its chain ended unknown without crossing a nesting hop).
 *
 * An overwrite of a map key encodes an origin instead of a parent and key,
 * so its key is the origin's, read from the update or the server.
 */
export type Placement = {
  root: string | null | undefined;
  top: boolean;
  key: string | null | undefined;
  /**
   * A partly duplicate item (the server has its start) whose own parent or
   * key differs from the server's struct it continues: never an honest
   * re-send, refused outright.
   */
  forged?: true;
};

const PLACEMENT_UNKNOWN: Placement = {
  root: undefined,
  top: false,
  key: undefined,
};
const PLACEMENT_NOWHERE: Placement = { root: null, top: false, key: null };
const PLACEMENT_FORGED: Placement = {
  root: undefined,
  top: false,
  key: undefined,
  forged: true,
};
/** Inside a type whose item isn't known yet: never a root's direct value. */
const PLACEMENT_NESTED_UNKNOWN: Placement = {
  root: undefined,
  top: false,
  key: null,
};

/** The decoded delete set of an update. */
export type UpdateDeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"];

export type TypeRootLookup = (type: Y.AbstractType<unknown>) => string | null;

/**
 * The root a type of the server's document belongs to: pointer hops up its
 * parents, memoised per type, then a lookup among the document's few roots.
 */
export function createTypeRootLookup(): TypeRootLookup {
  const memo = new Map<Y.AbstractType<unknown>, string | null>();
  return (type) => {
    const visited: Y.AbstractType<unknown>[] = [];
    let current = type;
    let root: string | null;
    for (;;) {
      const known = memo.get(current);
      if (known !== undefined) {
        root = known;
        break;
      }
      visited.push(current);
      const item = current._item;
      if (item === null) {
        root = Y.findRootTypeKey(current) ?? null;
        break;
      }
      const parent = item.parent;
      if (!(parent instanceof Y.AbstractType)) {
        root = null;
        break;
      }
      current = parent;
    }
    for (const seen of visited) memo.set(seen, root);
    return root;
  };
}

/** Every struct of a decoded update: items, GC and Skip. */
export type UpdateStructs = ReturnType<typeof Y.decodeUpdate>["structs"];

/**
 * Whether an update writes more than one struct block for a client (or an
 * empty block). Yjs's `readClientsStructRefs` keeps only the LAST block
 * per client, while `Y.decodeUpdate` returns every block's structs, so a
 * check over the decoded structs would see structs Yjs drops. Real
 * encoders (`writeClientsStructs`, `mergeUpdates`) write one non-empty
 * block per client, so such an update is refused as undecodable. (The
 * delete set needs no such rule: both `readDeleteSet` and
 * `readAndApplyDeleteSet` use every range of a repeated client.)
 */
export function hasRepeatedClientBlock(
  update: Uint8Array,
  structs: UpdateStructs,
): boolean {
  const blocks = decoding.readVarUint(decoding.createDecoder(update));
  const clients = new Set<number>();
  for (const struct of structs) clients.add(struct.id.client);
  return blocks !== clients.size;
}

/** An update struct a hop must not use (it may never integrate as sent). */
const UNTRUSTED = Symbol("untrusted-struct");

/** The ids an item needs from other clients before Yjs integrates it. */
function crossClientNeeds(struct: UpdateStructs[number]): Y.ID[] {
  if (!(struct instanceof Y.Item)) return [];
  const own = struct.id.client;
  const needs: Y.ID[] = [];
  for (const id of [struct.origin, struct.rightOrigin, struct.parent])
    if (id instanceof Y.ID && id.client !== own) needs.push(id);
  return needs;
}

/** A min-heap of (clock, client) waiters on one client's progress. */
class Waiters {
  private readonly heap: [number, number][] = [];
  push(clock: number, client: number): void {
    const heap = this.heap;
    heap.push([clock, client]);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (heap[parent][0] <= heap[index][0]) break;
      [heap[parent], heap[index]] = [heap[index], heap[parent]];
      index = parent;
    }
  }
  /** Removes and returns every waiter whose clock is below `end`. */
  takeBelow(end: number): number[] {
    const heap = this.heap;
    const woken: number[] = [];
    while (heap.length > 0 && heap[0][0] < end) {
      woken.push(heap[0][1]);
      const last = heap.pop() as [number, number];
      if (heap.length === 0) break;
      heap[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < heap.length && heap[left][0] < heap[smallest][0])
          smallest = left;
        if (right < heap.length && heap[right][0] < heap[smallest][0])
          smallest = right;
        if (smallest === index) break;
        [heap[smallest], heap[index]] = [heap[index], heap[smallest]];
        index = smallest;
      }
    }
    return woken;
  }
}

/**
 * Per client, the clock up to which Yjs integrates this update's structs
 * now, mirroring `integrateStructs` and `Item.getMissing`: a client's
 * structs integrate in order from the server's state; a gap or a Skip
 * stops them, and so does the first struct (a duplicate included) that
 * needs another client's id that is neither on the server nor in an
 * integrable struct of the update. Everything from there on stays pending
 * and can be replaced. A worklist with per-client waiters keeps it
 * O(n log n) however the clients depend on each other.
 */
function integrableEnds(
  structs: UpdateStructs,
  serverState: (client: number) => number,
): Map<number, number> {
  const lists = new Map<number, UpdateStructs>();
  for (const struct of structs) {
    const list = lists.get(struct.id.client) ?? [];
    list.push(struct);
    lists.set(struct.id.client, list);
  }
  const end = new Map<number, number>();
  const endOf = (client: number) => {
    let value = end.get(client);
    if (value === undefined) {
      value = serverState(client);
      end.set(client, value);
    }
    return value;
  };
  const position = new Map<number, number>();
  const waiters = new Map<number, Waiters>();
  const queue = [...lists.keys()];
  while (queue.length > 0) {
    const client = queue.pop() as number;
    const list = lists.get(client) ?? [];
    let index = position.get(client) ?? 0;
    const before = endOf(client);
    let current = before;
    scan: for (; index < list.length; index++) {
      const struct = list[index];
      // A gap or a Skip: nothing after it in this block integrates now.
      if (struct instanceof Y.Skip || struct.id.clock > current) {
        index = list.length;
        break;
      }
      for (const need of crossClientNeeds(struct))
        if (need.clock >= endOf(need.client)) {
          let queueFor = waiters.get(need.client);
          if (!queueFor) {
            queueFor = new Waiters();
            waiters.set(need.client, queueFor);
          }
          queueFor.push(need.clock, client);
          break scan;
        }
      current = Math.max(current, struct.id.clock + struct.length);
    }
    position.set(client, index);
    end.set(client, current);
    if (current > before)
      for (const woken of waiters.get(client)?.takeBelow(current) ?? [])
        queue.push(woken);
  }
  return end;
}

/**
 * Hops through an update's own items, as Yjs will integrate them (see
 * {@link createRootResolver}). Built once per update and shared by the
 * resolvers, so the integrable run is computed once.
 */
export type UpdateLookup = {
  /** The server's state for `client` (0 without a document). */
  serverState: (client: number) => number;
  /**
   * The update's item holding `id`, for a hop: `undefined` when the hop
   * must use the server's document (below its state, or not in the
   * update), {@link UNTRUSTED} when the update's copy may not integrate as
   * sent.
   */
  findInUpdate: (id: Y.ID) => Y.Item | typeof UNTRUSTED | undefined;
  /** The clock up to which Yjs integrates `client`'s structs now. */
  integrableEnd: (client: number) => number;
};

export function createUpdateLookup(
  structs: UpdateStructs,
  document: Y.Doc | undefined,
): UpdateLookup {
  const serverState = (client: number) =>
    document ? Y.getState(document.store, client) : 0;
  const byClient = new Map<number, Y.Item[]>();
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue;
    const items = byClient.get(struct.id.client) ?? [];
    items.push(struct);
    byClient.set(struct.id.client, items);
  }
  /** Per client, the end of the run of structs Yjs integrates now. */
  const trustedEnd = integrableEnds(structs, serverState);
  const findInUpdate = (id: Y.ID): Y.Item | typeof UNTRUSTED | undefined => {
    if (id.clock < serverState(id.client)) return undefined;
    const items = byClient.get(id.client);
    if (!items) return undefined;
    let low = 0;
    let high = items.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const item = items[middle];
      if (id.clock < item.id.clock) high = middle - 1;
      else if (id.clock >= item.id.clock + item.length) low = middle + 1;
      else
        return id.clock < (trustedEnd.get(id.client) ?? 0) ? item : UNTRUSTED;
    }
    return undefined;
  };
  const integrableEnd = (client: number) =>
    trustedEnd.get(client) ?? serverState(client);
  return { serverState, findInUpdate, integrableEnd };
}

/**
 * Finds where each item of an update lands. An item encodes its parent only
 * when it has no origin; otherwise it inherits the parent (and map key) of
 * its left (or right) origin. A parent encoded as an item id is a nested
 * type: its root is the root of the item that holds it.
 *
 * Hops follow what Yjs will integrate, never what the update merely says:
 * - an id below the server's state for its client resolves only from the
 *   server's document (Yjs skips the update's copy, so a forged duplicate
 *   with another parent changes nothing);
 * - an update struct is used for a hop only while that client's structs
 *   run contiguously from the server's state; after a clock gap or a Skip
 *   they stay pending and can be replaced by another struct with the same
 *   id. An origin hop through one is unknown (it fails closed: the item
 *   would inherit whatever parent and key the real struct has). A parent
 *   hop through one is nested-unknown: Yjs places an item with an id
 *   parent inside that item's type, or nowhere, never as a root's direct
 *   value (`Item.getMissing`);
 * - a struct the server already has is a duplicate: it lands nowhere, so
 *   it is never a write.
 *
 * Iterative (origin chains and nesting hops alike), so a hostile chain
 * can't overflow the stack; memoised, so each item is walked once.
 */
export function createRootResolver(
  structs: UpdateStructs,
  document: Y.Doc | undefined,
  rootOfType: TypeRootLookup,
  lookup: UpdateLookup = createUpdateLookup(structs, document),
): (item: Y.Item) => Placement {
  const { serverState, findInUpdate } = lookup;
  const memo = new Map<Y.Item, Placement>();

  /**
   * The placement of an item next to `id` (its origin) or, with `inside`,
   * inside the type that item `id` holds, from the server's document.
   */
  function placeInDocument(id: Y.ID, inside: boolean): Placement {
    const unknown = inside ? PLACEMENT_NESTED_UNKNOWN : PLACEMENT_UNKNOWN;
    if (!document) return unknown;
    let found: Y.AbstractStruct;
    try {
      found = Y.getItem(document.store, id);
    } catch {
      return unknown;
    }
    // Yjs discards an item whose origin or parent was garbage collected.
    if (!(found instanceof Y.Item)) return PLACEMENT_NOWHERE;
    if (inside) {
      const { content } = found;
      if (!(content instanceof Y.ContentType)) return PLACEMENT_NOWHERE;
      return { root: rootOfType(content.type), top: false, key: null };
    }
    const parent = found.parent;
    if (!(parent instanceof Y.AbstractType)) return PLACEMENT_NOWHERE;
    return {
      root: rootOfType(parent),
      top: parent._item === null,
      key: found.parentSub,
    };
  }

  /** Do two placements put an item in the same place? */
  const samePlace = (a: Placement, b: Placement) =>
    a.root === b.root && a.top === b.top && (!a.top || a.key === b.key);

  return (item) => {
    const state = serverState(item.id.client);
    // The server has it all: Yjs skips the update's copy.
    if (item.id.clock + item.length <= state) return PLACEMENT_NOWHERE;
    const own = resolve(item);
    // The server has its start: Yjs integrates the rest after its own
    // part, but with the item's OWN parent and key (integrate(offset) only
    // resets `left`), so the item is placed by its own fields, like any new
    // item. An honest overlap is an identical re-send: one whose place
    // differs from the server's struct it continues is refused.
    if (item.id.clock < state) {
      const kept = placeInDocument(
        Y.createID(item.id.client, state - 1),
        false,
      );
      if (kept.root !== null && !samePlace(own, kept)) return PLACEMENT_FORGED;
    }
    return own;
  };

  function resolve(item: Y.Item): Placement {
    // Items found along origin chains; a new segment starts at each hop
    // from a nested item to the item holding its type.
    const segments: Y.Item[][] = [];
    let segment: Y.Item[] = [];
    // A Set, not `includes`: a hostile chain would make that quadratic.
    const seen = new Set<Y.Item>();
    let current = item;
    let placement: Placement;
    for (;;) {
      const known = memo.get(current);
      if (known) {
        placement = known;
        break;
      }
      if (seen.has(current)) {
        placement = PLACEMENT_UNKNOWN;
        break;
      }
      seen.add(current);
      segment.push(current);
      const parent = current.parent as unknown;
      if (typeof parent === "string") {
        placement = { root: parent, top: true, key: current.parentSub };
        break;
      }
      if (parent !== null) {
        const id = parent as Y.ID;
        const holder = findInUpdate(id);
        if (holder === undefined) {
          placement = placeInDocument(id, true);
          break;
        }
        // Whatever ends up holding this id, Yjs places the item inside
        // that item's type (or nowhere, if it holds no type): never as a
        // root's direct value, so an untrusted holder is only unknown.
        if (holder === UNTRUSTED) {
          placement = PLACEMENT_NESTED_UNKNOWN;
          break;
        }
        segments.push(segment);
        segment = [];
        current = holder;
        continue;
      }
      const origin = current.origin ?? current.rightOrigin;
      if (!origin) {
        placement = PLACEMENT_UNKNOWN;
        break;
      }
      const next = findInUpdate(origin);
      if (next === UNTRUSTED) {
        placement = PLACEMENT_UNKNOWN;
        break;
      }
      if (next === undefined || seen.has(next)) {
        placement = placeInDocument(origin, false);
        break;
      }
      current = next;
    }
    for (const visited of segment) memo.set(visited, placement);
    if (segments.length > 0) {
      // Items that crossed a nesting hop are inside a type, whatever the
      // holder's root turns out to be.
      const nested: Placement =
        placement.root === undefined
          ? PLACEMENT_NESTED_UNKNOWN
          : { root: placement.root, top: false, key: null };
      for (const held of segments)
        for (const visited of held) memo.set(visited, nested);
    }
    return memo.get(item) ?? placement;
  }
}

/** The map keys of an update's items and of the ids they point at. */
export type MapKeyResolver = {
  /**
   * The key `item` lands under: a `Y.Map` entry or an element attribute,
   * at any depth (`null`: a list item, or nowhere; `undefined`: not known
   * yet).
   */
  keyOf: (item: Y.Item) => string | null | undefined;
  /** The key of the item holding `id`, as {@link MapKeyResolver.keyOf}. */
  keyAt: (id: Y.ID) => string | null | undefined;
};

/**
 * Resolves map keys for an update. Yjs gives an item with an origin its
 * left (or right) origin's key, so the key is read along origin chains
 * only, with the same hops as {@link createRootResolver}: through the
 * update's integrable structs, else from the server's document, and
 * unknown through a struct that may stay pending or an id nobody has
 * sent.
 *
 * Iterative and memoised, so a hostile chain costs one walk.
 */
export function createMapKeyResolver(
  document: Y.Doc | undefined,
  { findInUpdate }: UpdateLookup,
): MapKeyResolver {
  const memo = new Map<Y.Item, string | null | undefined>();
  const keyInDocument = (id: Y.ID): string | null | undefined => {
    if (!document) return undefined;
    let found: Y.AbstractStruct;
    try {
      found = Y.getItem(document.store, id);
    } catch {
      return undefined;
    }
    // Yjs discards an item whose origin was garbage collected.
    return found instanceof Y.Item ? found.parentSub : null;
  };
  const keyOf = (item: Y.Item): string | null | undefined => {
    const chain: Y.Item[] = [];
    const seen = new Set<Y.Item>();
    let current = item;
    let key: string | null | undefined;
    for (;;) {
      if (memo.has(current)) {
        key = memo.get(current);
        break;
      }
      if (seen.has(current)) {
        key = undefined;
        break;
      }
      seen.add(current);
      chain.push(current);
      // Encoded only without an origin, with the key it lands under.
      if (current.parent !== null) {
        key = current.parentSub;
        break;
      }
      const origin = current.origin ?? current.rightOrigin;
      const next = origin ? findInUpdate(origin) : UNTRUSTED;
      if (next === UNTRUSTED) {
        key = undefined;
        break;
      }
      if (next === undefined) {
        key = keyInDocument(origin as Y.ID);
        break;
      }
      current = next;
    }
    for (const visited of chain) memo.set(visited, key);
    return key;
  };
  const keyAt = (id: Y.ID): string | null | undefined => {
    const holder = findInUpdate(id);
    if (holder === UNTRUSTED) return undefined;
    return holder === undefined ? keyInDocument(id) : keyOf(holder);
  };
  return { keyOf, keyAt };
}

/**
 * Calls `visit` with every item of the server's document the delete set
 * newly deletes, and its root (comments design §7.2), until it returns
 * `false`. Walks the server's structs in each range as Yjs does when it
 * applies deletes, so the cost is of the same order; items already deleted
 * change nothing and are skipped. Items only in the update are left to the
 * caller, which sees them as insertions.
 */
export function forEachNewlyDeleted(
  ds: UpdateDeleteSet,
  document: Y.Doc,
  rootOfType: TypeRootLookup,
  visit: (item: Y.Item, root: string | null) => boolean,
): void {
  for (const [client, deletes] of ds.clients) {
    const structs = document.store.clients.get(client);
    if (!structs || structs.length === 0) continue;
    const last = structs[structs.length - 1];
    const state = last.id.clock + last.length;
    for (const { clock, len } of deletes) {
      if (len <= 0 || clock >= state) continue;
      const end = clock + len;
      for (
        let index = Y.findIndexSS(structs, clock);
        index < structs.length;
        index++
      ) {
        const struct = structs[index];
        if (struct.id.clock >= end) break;
        if (!(struct instanceof Y.Item) || struct.deleted) continue;
        const parent = struct.parent;
        if (!(parent instanceof Y.AbstractType)) continue;
        if (!visit(struct, rootOfType(parent))) return;
      }
    }
  }
}
