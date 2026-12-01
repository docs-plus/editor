/**
 * Pure layout rules of the comments UI (comments design §11.2, §11.3):
 * which surface the right margin has room for, where rail cards go, and
 * which marker each line gets. No DOM: the layer measures and passes
 * numbers in, so the rules are unit-tested.
 */

/** A rail card is 248 px wide; with its gutters it needs 280 px. */
export const RAIL_MIN_PX = 280;
export const RAIL_CARD_PX = 248;
/** A 20 px marker needs a 28 px gutter. */
export const MARKER_MIN_PX = 28;
/** Below this viewport width only highlights show (phones). */
export const PHONE_MAX_PX = 640;
/** Space kept between rail cards. */
export const CARD_GAP_PX = 8;
/** Markers within this many px share a line. */
export const LINE_SLOP_PX = 4;

export type CommentsSurface = "rail" | "markers" | "highlights";

/** What the space to the right of the page holds (§11.2). */
export function surfaceFor(
  rightSpace: number,
  viewportWidth: number,
): CommentsSurface {
  if (viewportWidth < PHONE_MAX_PX) return "highlights";
  if (rightSpace >= RAIL_MIN_PX) return "rail";
  if (rightSpace >= MARKER_MIN_PX) return "markers";
  return "highlights";
}

export interface CardBox {
  id: string;
  /** The top of its anchor line, in the scroll container's content px. */
  wanted: number;
  height: number;
}

/**
 * Card tops (§11.3): each card wants its line; walking down in document
 * order a card sits at `max(wanted, previous bottom + gap)`. The active
 * card is pinned to its line, and the cards above it are walked upward to
 * make way, as in Google Docs. `cards` must be in document order.
 */
export function placeCards(
  cards: readonly CardBox[],
  activeId: string | null,
  gap = CARD_GAP_PX,
): Map<string, number> {
  const tops = new Map<string, number>();
  const pinned = activeId ? cards.findIndex(({ id }) => id === activeId) : -1;
  if (pinned < 0) {
    let bottom = Number.NEGATIVE_INFINITY;
    for (const card of cards) {
      const top = Math.max(card.wanted, bottom + gap);
      tops.set(card.id, top);
      bottom = top + card.height;
    }
    return tops;
  }
  const active = cards[pinned];
  tops.set(active.id, active.wanted);
  // Below the active card: walk down.
  let bottom = active.wanted + active.height;
  for (let at = pinned + 1; at < cards.length; at++) {
    const card = cards[at];
    const top = Math.max(card.wanted, bottom + gap);
    tops.set(card.id, top);
    bottom = top + card.height;
  }
  // Above it: walk up, each card ending at least `gap` above the next.
  let ceiling = active.wanted;
  for (let at = pinned - 1; at >= 0; at--) {
    const card = cards[at];
    const top = Math.min(card.wanted, ceiling - gap - card.height);
    tops.set(card.id, top);
    ceiling = top;
  }
  return tops;
}

export interface LineThread {
  id: string;
  top: number;
}

/**
 * One marker per line, never a count (§11.2): threads whose lines start
 * within `LINE_SLOP_PX` share the first one's marker. `threads` must be
 * sorted by `top`.
 */
export function markerLines(
  threads: readonly LineThread[],
): { top: number; ids: string[] }[] {
  const lines: { top: number; ids: string[] }[] = [];
  for (const { id, top } of threads) {
    const last = lines.at(-1);
    if (last && top - last.top <= LINE_SLOP_PX) last.ids.push(id);
    else lines.push({ top, ids: [id] });
  }
  return lines;
}

/**
 * Next comment (§11.5): the first open thread starting after `caret`, or
 * for `-1` the last one starting before it; wraps around. With the caret
 * on the start of `current` (threads can share a start), it steps by
 * `current`'s place in `order` instead, so each of them is visited.
 */
export function stepFrom(
  order: readonly string[],
  ranges: ReadonlyMap<string, { from: number }>,
  caret: number,
  dir: 1 | -1,
  current: string | null = null,
): string | null {
  if (!order.length) return null;
  const here = current ? order.indexOf(current) : -1;
  if (here >= 0 && ranges.get(order[here])?.from === caret) {
    return order[(here + dir + order.length) % order.length];
  }
  const starts = order.map((tid) => ranges.get(tid)?.from ?? 0);
  if (dir === 1) {
    const at = starts.findIndex((from) => from > caret);
    return order[at < 0 ? 0 : at];
  }
  let at = -1;
  starts.forEach((from, index) => {
    if (from < caret) at = index;
  });
  return order[at < 0 ? order.length - 1 : at];
}

/** "14:10" today, "Nov 3" this year, else "Nov 3, 2025". */
export function formatCommentTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}
