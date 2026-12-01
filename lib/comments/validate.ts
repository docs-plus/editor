/**
 * The comments validator (comments design §7.3, P4.2f-2): the struct-level
 * half on top of the per-entry check (`entry-check.ts`). Pure, with no
 * Hocuspocus imports: the Hocus document guard runs it on every update that
 * touches the `comments` root, and `checkCommentUpdate` runs it on a bare
 * update for the client agreement tests and import guards.
 *
 * It rejects and never repairs. Two outcomes refuse:
 * - `schema_rejected`: shape, key, content type, anchors, times, overwrites,
 *   or a write the server's `HOCUS_COMMENTS` mode doesn't allow. Only a
 *   hostile, broken or outdated client gets here.
 * - `comments_full`: a cap. An honest client can get here (a week of
 *   offline comments), so it has its own reason and recovery: caps count
 *   net live keys after the update, and an update that lowers or keeps
 *   every count always passes.
 */
import * as Y from "yjs";

import { checkEntry } from "@/lib/comments/entry-check";
import { type CommentLimits, SERVER_LIMITS } from "@/lib/comments/limits";
import { entryBytes } from "@/lib/comments/measure";
import { COMMENTS_ROOT, parseKey } from "@/lib/comments/model";
import {
  createRootResolver,
  createTypeRootLookup,
  forEachNewlyDeleted,
  type Placement,
  type UpdateDeleteSet,
} from "@/lib/security/update-roots";

/**
 * `HOCUS_COMMENTS` (§7.7): `on` accepts valid writes; `readonly` refuses
 * new `t:` and `m:` keys and message edits (resolve, re-anchor and deletes
 * pass); `off` refuses every comment write except deletes (key deletions
 * and a message's delete marker).
 */
export type CommentsMode = "on" | "readonly" | "off";

export function parseCommentsMode(value: string | undefined): CommentsMode {
  const raw = value?.trim().toLowerCase();
  return raw === "on" || raw === "readonly" ? raw : "off";
}

/** An update's writes and deletions in the `comments` root. */
export type CommentChanges = {
  /** Items placed in `comments`, with their placement. */
  writes: { item: Y.Item; placement: Placement }[];
  /**
   * Values whose root isn't known yet (pending). In a document that holds
   * comments they fail closed: once their origin arrives they would land
   * unchecked, and honest map writes always carry a parent or an origin
   * the server has (a refused resume race recovers on the next sync step 2,
   * which carries both).
   */
  unresolvedValues: number;
  /** Keys of `comments` entries the delete set newly deletes. */
  deletedKeys: string[];
};

export const emptyCommentChanges = (): CommentChanges => ({
  writes: [],
  unresolvedValues: 0,
  deletedKeys: [],
});

/** Adds `item` to `changes` when it lands in `comments` or may (pending). */
export function noteCommentItem(
  changes: CommentChanges,
  item: Y.Item,
  placement: Placement,
): void {
  if (placement.root === COMMENTS_ROOT)
    changes.writes.push({ item, placement });
  else if (placement.root === undefined && item.content instanceof Y.ContentAny)
    changes.unresolvedValues += 1;
}

/** Live counts of a comments map, per thread too. */
export type CommentTally = {
  threads: number;
  messages: number;
  bytes: number;
  perThread: Map<string, number>;
};

function addEntry(
  tally: CommentTally,
  key: string,
  value: unknown,
  sign: 1 | -1,
) {
  // A nested type stored before the validator holds a document reference:
  // count its key only, never walk it.
  tally.bytes +=
    sign *
    (value instanceof Y.AbstractType
      ? entryBytes(key, null)
      : entryBytes(key, value));
  const parsed = parseKey(key);
  if (parsed?.kind === "t") tally.threads += sign;
  if (parsed?.kind === "m") {
    tally.messages += sign;
    const count = (tally.perThread.get(parsed.tid) ?? 0) + sign;
    if (count > 0) tally.perThread.set(parsed.tid, count);
    else tally.perThread.delete(parsed.tid);
  }
}

/** Counts every live entry of `map`. O(keys): load time only. */
export function tallyComments(map: Y.Map<unknown>): CommentTally {
  const tally: CommentTally = {
    threads: 0,
    messages: 0,
    bytes: 0,
    perThread: new Map(),
  };
  map.forEach((value, key) => {
    addEntry(tally, key, value, 1);
  });
  return tally;
}

/**
 * Keeps `tally` equal to the map's live counts from its own change events
 * (overwrites subtract the old value, so re-anchors never grow it).
 * Returns the unsubscribe.
 */
export function trackComments(
  map: Y.Map<unknown>,
  tally: CommentTally,
): () => void {
  const observer = (event: Y.YMapEvent<unknown>) => {
    for (const [key, change] of event.changes.keys) {
      if (change.action !== "add") addEntry(tally, key, change.oldValue, -1);
      if (change.action !== "delete") addEntry(tally, key, map.get(key), 1);
    }
  };
  map.observe(observer);
  return () => map.unobserve(observer);
}

/** Keys of anchors, status and messages whose thread head is gone. */
export function findOrphanKeys(map: Y.Map<unknown>): string[] {
  const orphans: string[] = [];
  for (const key of map.keys()) {
    const parsed = parseKey(key);
    if (parsed && parsed.kind !== "t" && !map.has(`t:${parsed.tid}`))
      orphans.push(key);
  }
  return orphans;
}

export type CommentVerdict =
  | {
      ok: true;
      /** New live `t:` keys, for the per-connection rate (§7.4). */
      newThreads: number;
      /** New or edited live messages (not delete markers). */
      newMessages: number;
    }
  | { ok: false; code: "schema_rejected"; reason: string }
  | {
      ok: false;
      code: "comments_full";
      reason: "threads" | "messages" | "messagesPerThread" | "bytes";
    };

export type ValidateContext = {
  /** The server's `comments` map, before the update. */
  map: Y.Map<unknown>;
  /** Its live counts (`tallyComments`, kept by `trackComments`). */
  tally: CommentTally;
  /** The update's delete set: values it deletes in the same update don't count. */
  ds: UpdateDeleteSet;
  mode: CommentsMode;
  now: number;
  limits?: CommentLimits;
};

type Rec = Record<string, unknown>;

/** The live value a key holds on the server (`undefined` when none). */
function liveValue(map: Y.Map<unknown>, key: string): unknown {
  const item = map._map.get(key);
  if (!item || item.deleted || !(item.content instanceof Y.ContentAny))
    return undefined;
  return item.content.arr[0];
}

const authorId = (value: unknown) =>
  ((value as Rec | undefined)?.au as Rec | undefined)?.id;

const isDeleteMarker = (value: unknown) => (value as Rec).del === true;

const refuse = (reason: string): CommentVerdict => ({
  ok: false,
  code: "schema_rejected",
  reason,
});

/** Why `changes` must be refused, or what they add, for the rate limits. */
export function validateCommentChanges(
  changes: CommentChanges,
  { map, tally, ds, mode, now, limits = SERVER_LIMITS }: ValidateContext,
): CommentVerdict {
  if (changes.unresolvedValues > 0) return refuse("unresolved");
  // The value each key holds after the update (the largest, when one
  // update writes a key twice), or null when the update leaves it deleted.
  const after = new Map<string, unknown>();
  for (const { item, placement } of changes.writes) {
    if (!placement.top) return refuse("nested");
    const { key } = placement;
    if (key === undefined) return refuse("unresolved");
    if (key === null) return refuse("map_shape");
    const { content } = item;
    if (content instanceof Y.ContentDeleted) {
      if (!after.has(key)) after.set(key, null);
      continue;
    }
    if (!(content instanceof Y.ContentAny) || content.arr.length !== 1)
      return refuse("content_type");
    const parsed = parseKey(key);
    if (!parsed) return refuse("key");
    const value = content.arr[0];
    const reason = checkEntry(key, value, { limits, now });
    if (reason) return refuse(reason);
    const marker = parsed.kind === "m" && isDeleteMarker(value);
    if (mode === "off" && !marker) return refuse("comments_off");
    if (
      mode === "readonly" &&
      (parsed.kind === "t" || (parsed.kind === "m" && !marker))
    )
      return refuse("comments_readonly");
    const previous = liveValue(map, key);
    if (previous !== undefined) {
      if (parsed.kind === "t") return refuse("head_overwrite");
      if (
        parsed.kind === "m" &&
        (authorId(previous) !== authorId(value) ||
          (previous as Rec).c !== (value as Rec).c)
      )
        return refuse("message_overwrite");
    }
    if (Y.isDeleted(ds, item.id)) {
      if (!after.has(key)) after.set(key, null);
      continue;
    }
    const kept = after.get(key);
    if (kept == null || entryBytes(key, value) > entryBytes(key, kept))
      after.set(key, value);
  }
  for (const key of changes.deletedKeys)
    if (!after.has(key)) after.set(key, null);
  return countVerdict(after, map, tally, limits);
}

/**
 * Applies the update's net change per key to the live counts. A cap refuses
 * only an update that grows threads, messages (in all or in one thread) or
 * the bytes of heads and messages; anchors and status overwrites never do,
 * so a re-anchor or a resolve always passes.
 *
 * `after`: per touched key, the value it holds after the update, or `null`
 * when the update leaves it deleted (a map key shows its newest item, so a
 * deleted newest item hides the key).
 */
function countVerdict(
  after: Map<string, unknown>,
  map: Y.Map<unknown>,
  tally: CommentTally,
  limits: CommentLimits,
): CommentVerdict {
  let threads = 0;
  let messages = 0;
  let bytes = 0;
  let grown = 0;
  let newThreads = 0;
  let newMessages = 0;
  const perThread = new Map<string, number>();
  for (const [key, next] of after) {
    const parsed = parseKey(key);
    if (!parsed) continue;
    const before = liveValue(map, key);
    const wasLive = before !== undefined;
    const nowLive = next !== null;
    const delta = Number(nowLive) - Number(wasLive);
    const change =
      (nowLive ? entryBytes(key, next) : 0) -
      (wasLive ? entryBytes(key, before) : 0);
    bytes += change;
    if (parsed.kind === "t") {
      threads += delta;
      if (delta > 0) newThreads += 1;
    } else if (parsed.kind === "m") {
      messages += delta;
      if (delta !== 0)
        perThread.set(parsed.tid, (perThread.get(parsed.tid) ?? 0) + delta);
      if (nowLive && !isDeleteMarker(next)) newMessages += 1;
    } else continue;
    if (change > 0) grown += change;
  }
  const full = (
    reason: "threads" | "messages" | "messagesPerThread" | "bytes",
  ): CommentVerdict => ({ ok: false, code: "comments_full", reason });
  if (threads > 0 && tally.threads + threads > limits.threads)
    return full("threads");
  if (messages > 0 && tally.messages + messages > limits.messages)
    return full("messages");
  for (const [tid, delta] of perThread)
    if (
      delta > 0 &&
      (tally.perThread.get(tid) ?? 0) + delta > limits.messagesPerThread
    )
      return full("messagesPerThread");
  if (grown > 0 && tally.bytes + bytes > limits.bytes) return full("bytes");
  return { ok: true, newThreads, newMessages };
}

/**
 * Collects the `comments` changes of an update with its own decode: for
 * callers outside the Hocus guard (which collects them in its one pass).
 */
export function collectCommentChanges(
  update: Uint8Array,
  document: Y.Doc,
): { changes: CommentChanges; ds: UpdateDeleteSet } {
  const { structs, ds } = Y.decodeUpdate(update);
  const items = structs.filter(
    (struct): struct is Y.Item => struct instanceof Y.Item,
  );
  const rootOfType = createTypeRootLookup();
  const placeOf = createRootResolver(items, document, rootOfType);
  const changes = emptyCommentChanges();
  for (const item of items) noteCommentItem(changes, item, placeOf(item));
  forEachNewlyDeleted(ds, document, rootOfType, (item, root) => {
    if (root === COMMENTS_ROOT && item.parentSub !== null)
      changes.deletedKeys.push(item.parentSub);
    return true;
  });
  return { changes, ds };
}

/**
 * Validates `update` against `document` (not applied). Counts the map from
 * scratch, so it is O(keys): for tests and imports, not per live update.
 */
export function checkCommentUpdate(
  update: Uint8Array,
  document: Y.Doc,
  options: { mode?: CommentsMode; now: number; limits?: CommentLimits },
): CommentVerdict {
  let collected: ReturnType<typeof collectCommentChanges>;
  try {
    collected = collectCommentChanges(update, document);
  } catch {
    return refuse("malformed");
  }
  const map = document.getMap<unknown>(COMMENTS_ROOT);
  return validateCommentChanges(collected.changes, {
    map,
    tally: tallyComments(map),
    ds: collected.ds,
    mode: options.mode ?? "on",
    now: options.now,
    limits: options.limits,
  });
}
