import * as Y from "yjs";

/**
 * Collected (GC) structs someone wrote at another person's next clocks
 * (#421).
 *
 * A GC struct says only "these clocks were collected": no placement, no
 * content. So a plant needs nothing guessed, only a person's client id and
 * next clock (their last awareness state shows both). While they are away,
 * the server takes it like any other write, and then:
 * - their frames over those clocks are skipped as repeats, and their next
 *   ones (anchored on their own items there) are collected as Yjs
 *   integrates them, since their left neighbour is collected;
 * - the server's sync step 2 deletes the clocks on their side too: Yjs
 *   counts every GC struct as deleted in a document's delete set.
 *
 * It can't be refused when it arrives: honest clients send GC structs over
 * clocks the server has never seen. Yjs collects the content of whatever a
 * deleted type held, so text typed into a paragraph and deleted with it
 * offline, or in one transaction, goes out collected.
 *
 * So the server remembers, per loaded document, the clocks it took as
 * collected from an update without having seen them (suspect runs). Yjs
 * collects an item into a GC struct only once its parent is deleted (an
 * item deleted in a live parent keeps its placement, with deleted
 * content), and the deleting client's delete set travels with it. So,
 * over a suspect run:
 * - an update placing an item in a type that is live on the server
 *   ({@link placedInLiveType}) is writing over a plant
 *   (`update-overlap.ts` refuses it with a hint, `kind: "gc"`);
 * - an update anchoring an item on its own client's suspect clocks
 *   ({@link anchoredOnSuspect}) is continuing past one: refused the same
 *   way, from the run's start.
 * Honest updates meet neither: a stale copy re-sending items written
 * before their paragraph went places them in that deleted paragraph.
 *
 * The server's sync step 2 also leaves suspect runs out of its delete set
 * ({@link keepingSuspects}). Honest copies lose nothing: whatever Yjs
 * collected sits under a deleted item the delete set still names, and
 * deleting that deletes everything under it.
 *
 * Only suspect runs: the guard collects forged map entries itself, under
 * live parents (`map-entry-shape.ts`), and honest device copies re-send
 * them and must see them deleted. Kept in memory, so a plant made before
 * a Hocus restart is no longer told apart once the document reloads.
 */

type Run = [from: number, to: number];

/** Per document, per client: collected runs, sorted and merged. */
const suspects = new WeakMap<Y.Doc, Map<number, Run[]>>();

/** Adds `[from, to)` to sorted, merged `runs`. */
function addRun(runs: Run[], from: number, to: number): void {
  let index = 0;
  while (index < runs.length && runs[index][1] < from) index++;
  let start = from;
  let end = to;
  let count = 0;
  while (index + count < runs.length && runs[index + count][0] <= end) {
    start = Math.min(start, runs[index + count][0]);
    end = Math.max(end, runs[index + count][1]);
    count++;
  }
  runs.splice(index, count, [start, end]);
}

function record(document: Y.Doc, client: number, from: number, to: number) {
  if (to <= from) return;
  let byClient = suspects.get(document);
  if (!byClient) {
    byClient = new Map();
    suspects.set(document, byClient);
  }
  const runs = byClient.get(client) ?? [];
  addRun(runs, from, to);
  byClient.set(client, runs);
}

/**
 * Per client, the clocks past the server's state that a decoded update's
 * GC structs write (pending ones too: they integrate once the gap fills).
 */
export function unseenCollectedRuns(
  structs: readonly unknown[],
  document: Y.Doc,
): Map<number, Run[]> {
  const runs = new Map<number, Run[]>();
  for (const struct of structs) {
    if (!(struct instanceof Y.GC)) continue;
    const { client, clock } = struct.id;
    const from = Math.max(clock, Y.getState(document.store, client));
    const to = clock + struct.length;
    if (to <= from) continue;
    const list = runs.get(client) ?? [];
    addRun(list, from, to);
    runs.set(client, list);
  }
  return runs;
}

/** Records what {@link unseenCollectedRuns} found, once the update is taken. */
export function recordSuspectRuns(
  document: Y.Doc,
  runs: ReadonlyMap<number, readonly Run[]>,
): void {
  for (const [client, list] of runs)
    for (const [from, to] of list) record(document, client, from, to);
}

/** Whether `document` has any suspect run. */
export function hasSuspects(document: Y.Doc): boolean {
  return (suspects.get(document)?.size ?? 0) > 0;
}

/**
 * The first clock of the suspect run holding `client`'s `clock`, when the
 * server holds that clock collected; else null.
 */
export function suspectRunStart(
  document: Y.Doc,
  client: number,
  clock: number,
): number | null {
  const runs = suspects.get(document)?.get(client);
  if (!runs) return null;
  const run = runs.find(([from, to]) => from <= clock && clock < to);
  if (!run || clock >= Y.getState(document.store, client)) return null;
  const structs = document.store.clients.get(client);
  if (!structs || structs[Y.findIndexSS(structs, clock)] instanceof Y.Item)
    return null;
  return run[0];
}

/** Whether `type` is live: a root, or held by an item not deleted. */
const isLive = (type: unknown) =>
  type instanceof Y.AbstractType &&
  (type._item === null || !type._item.deleted);

/** The server's struct at `id`, or null when it doesn't hold that clock. */
function heldStruct(document: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(document.store, id.client)) return null;
  // Typed as an item; a GC struct at that clock comes back as is.
  const struct: unknown = Y.getItem(document.store, id);
  return struct instanceof Y.Item || struct instanceof Y.GC ? struct : null;
}

/**
 * Whether a decoded (not integrated) item goes into a type that is live
 * on the server: its encoded parent, or the parent of a neighbour it is
 * anchored on. False when the server can't tell (neighbours collected or
 * not held).
 */
export function placedInLiveType(item: Y.Item, document: Y.Doc): boolean {
  if (item.origin === null && item.rightOrigin === null) {
    const parent = item.parent as unknown;
    if (typeof parent === "string") return true;
    if (!(parent instanceof Y.ID)) return false;
    const holder = heldStruct(document, parent);
    return (
      holder instanceof Y.Item &&
      !holder.deleted &&
      holder.content instanceof Y.ContentType
    );
  }
  for (const id of [item.origin, item.rightOrigin]) {
    const neighbour = id && heldStruct(document, id);
    if (neighbour instanceof Y.Item) return isLive(neighbour.parent);
  }
  return false;
}

/**
 * The first clock of a suspect run `item` is anchored on under its own
 * client (its left or right neighbour), or null.
 */
export function anchoredOnSuspect(
  item: Y.Item,
  document: Y.Doc,
): number | null {
  if (!suspects.has(document)) return null;
  for (const id of [item.origin, item.rightOrigin]) {
    if (!id || id.client !== item.id.client) continue;
    const start = suspectRunStart(document, id.client, id.clock);
    if (start !== null) return start;
  }
  return null;
}

/** A GC struct the delete set leaves out. */
class KeptGC extends Y.GC {
  override get deleted() {
    return false;
  }
}

/**
 * `encode()` (synchronous) with the GC structs over suspect runs left out
 * of every delete set it writes; the store is restored before it returns.
 */
export function keepingSuspects<T>(document: Y.Doc, encode: () => T): T {
  const byClient = suspects.get(document);
  if (!byClient) return encode();
  const swapped: [structs: (Y.Item | Y.GC)[], index: number, gc: Y.GC][] = [];
  try {
    for (const [client, runs] of byClient) {
      const structs = document.store.clients.get(client);
      if (!structs) continue;
      const state = Y.getState(document.store, client);
      for (const [from, to] of runs) {
        if (from >= state) continue;
        for (
          let index = Y.findIndexSS(structs, from);
          index < structs.length && structs[index].id.clock < to;
          index++
        ) {
          const struct = structs[index];
          if (struct instanceof Y.Item || struct instanceof KeptGC) continue;
          structs[index] = new KeptGC(struct.id, struct.length);
          swapped.push([structs, index, struct]);
        }
      }
    }
    return encode();
  } finally {
    for (const [structs, index, gc] of swapped) structs[index] = gc;
  }
}
