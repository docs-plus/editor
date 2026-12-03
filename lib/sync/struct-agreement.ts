import * as Y from "yjs";

/**
 * Whether two copies of one client's clocks agree: the same placement and,
 * where both still hold it, the same content. An honest client never
 * writes one clock twice, so its copies always agree; two that don't mean
 * someone else wrote that client's clocks (#414).
 *
 * Shared by the server's overlap check (`lib/security/update-overlap.ts`)
 * and a session's own check of what reaches it under ids it wrote
 * (`lib/sync/overlap-verify.ts`). Yjs only.
 */

/** Where the item holding a clock is anchored, as Yjs encodes it. */
export type Anchor = {
  origin: Y.ID | null;
  right: Y.ID | null;
  /** A root name, or the id of the item holding a nested type. */
  parent: string | Y.ID | null;
  sub: string | null;
};

const sameId = (a: Y.ID | null, b: Y.ID | null) =>
  a === null || b === null ? a === b : Y.compareIDs(a, b);

export function sameAnchor(a: Anchor, b: Anchor): boolean {
  if (!sameId(a.origin, b.origin) || !sameId(a.right, b.right)) return false;
  // With an origin, the parent is the origin's: Yjs encodes none.
  if (a.origin !== null || a.right !== null) return true;
  if (a.sub !== b.sub) return false;
  if (typeof a.parent === "string" || typeof b.parent === "string")
    return a.parent === b.parent;
  return sameId(a.parent, b.parent);
}

/** The anchor of `item` at `clock`, inside it: a cut there anchors left. */
export function anchorAt(
  item: Y.Item,
  clock: number,
  parent: Anchor["parent"],
): Anchor {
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
export const encodedParent = (item: Y.Item): Anchor["parent"] =>
  (item.parent as unknown as string | Y.ID | null) ?? null;

/** An integrated item's parent, in the form an update encodes it. */
export function integratedParent(item: Y.Item): Anchor["parent"] {
  const parent = item.parent;
  if (!(parent instanceof Y.AbstractType)) return null;
  if (parent._item !== null) return parent._item.id;
  return Y.findRootTypeKey(parent);
}

/** Collected content: what it held can't be compared any more. */
export const isCollected = (item: Y.Item) =>
  item.content instanceof Y.ContentDeleted;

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

const REPLACEMENT = 0xfffd;
const isSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdfff;

/**
 * Yjs splits a string item inside a surrogate pair by writing U+FFFD over
 * both halves, so one copy may hold U+FFFD where the other still holds
 * the pair's half. Nothing else differs between honest copies.
 */
const sameUnit = (a: number, b: number) =>
  a === b ||
  (a === REPLACEMENT && isSurrogate(b)) ||
  (b === REPLACEMENT && isSurrogate(a));

/**
 * The first clock in `[from, to)` where `a` and `b` (both live, not
 * collected) hold other content, or null when they agree.
 */
export function firstContentDifference(
  a: Y.Item,
  b: Y.Item,
  from: number,
  to: number,
): number | null {
  if (a.content.constructor !== b.content.constructor) return from;
  if (a.content instanceof Y.ContentString) {
    const left = (a.content as Y.ContentString).str;
    const right = (b.content as Y.ContentString).str;
    for (let clock = from; clock < to; clock++) {
      const x = left.charCodeAt(clock - a.id.clock);
      const y = right.charCodeAt(clock - b.id.clock);
      if (!sameUnit(x, y)) return clock;
    }
    return null;
  }
  const left = contentBytes(a, from, to);
  const right = contentBytes(b, from, to);
  return left.length === right.length &&
    left.every((byte, i) => byte === right[i])
    ? null
    : from;
}

/**
 * Whether `a` and `b` hold the same content over `[from, to)`, collected
 * content matching anything.
 */
export function sameContent(a: Y.Item, b: Y.Item, from: number, to: number) {
  if (isCollected(a) || isCollected(b)) return true;
  return firstContentDifference(a, b, from, to) === null;
}
