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
import { hasConflictingOverlap } from "@/lib/security/update-overlap";
import {
  createRootResolver,
  createTypeRootLookup,
  forEachNewlyDeleted,
  hasRepeatedClientBlock,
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
   * Items whose root isn't known yet (Yjs holds them pending) that could be
   * a root map's direct value: an overwrite (it encodes only an origin)
   * whose origin is in neither the update nor the server's document, with
   * content that isn't the editor's own text, marks, elements or deletions.
   * In a document that holds comments they fail closed with
   * `comments_unresolved` (4425): once their origin arrives they would
   * integrate over its key unchecked. Items inside a type (an element's
   * attributes, set on a new element or one the server lacks) are never
   * counted: a parent hop places an item inside a type or nowhere, even
   * through a struct that may not integrate as sent. An origin hop through
   * such a struct (a duplicate of one the server has, or one after a clock
   * gap or Skip, which stays pending and can be replaced) is counted: the
   * item would inherit whatever parent and key the real struct has.
   *
   * An honest client gets here only when an update overwrites a value the
   * server hasn't received yet, before the update carrying it lands:
   * editing a comment made offline, or **changing** an attribute (heading
   * level, alignment, `dir`, a task's check) of an element the server
   * doesn't have yet, typically right after a resume or a dropped update.
   * The client reconnects after a short backoff and its next sync step 2
   * carries both.
   */
  unresolvedValues: number;
  /** Keys of `comments` entries the delete set newly deletes. */
  deletedKeys: string[];
  /** Partly duplicate items placed apart from the server's struct (forged). */
  forged: number;
};

export const emptyCommentChanges = (): CommentChanges => ({
  writes: [],
  unresolvedValues: 0,
  deletedKeys: [],
  forged: 0,
});

/**
 * What the editor fragment's own writes hold: text, marks, elements and
 * deletions. Only these may stay pending in a document that holds
 * comments: a client resuming from its device copy types before its sync
 * step 2 lands, and refusing that would loop. Should one of them land in
 * `comments` once its origin arrives, {@link watchCommentValues} removes it.
 */
function isEditorContent(content: Y.Item["content"]): boolean {
  return (
    content instanceof Y.ContentString ||
    content instanceof Y.ContentFormat ||
    content instanceof Y.ContentDeleted ||
    (content instanceof Y.ContentType &&
      (content.type instanceof Y.XmlElement ||
        content.type instanceof Y.XmlText))
  );
}

/** Adds `item` to `changes` when it lands in `comments` or may (pending). */
export function noteCommentItem(
  changes: CommentChanges,
  item: Y.Item,
  placement: Placement,
): void {
  if (placement.forged) changes.forged += 1;
  else if (placement.root === COMMENTS_ROOT)
    changes.writes.push({ item, placement });
  // Only an item that could still be a root map's direct value: anything
  // reached through a nesting hop (an element's attributes) never is.
  else if (
    placement.root === undefined &&
    placement.key === undefined &&
    !isEditorContent(item.content)
  )
    changes.unresolvedValues += 1;
}

/** A plain JSON object: no other prototype (lib0 sets one for `__proto__`). */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** The key's live value is one plain record in a `ContentAny` (or none). */
function holdsPlainValue(map: Y.Map<unknown>, key: string): boolean {
  const item = map._map.get(key);
  if (!item || item.deleted) return true;
  const { content } = item;
  return (
    content instanceof Y.ContentAny &&
    content.arr.length === 1 &&
    isPlainRecord(content.arr[0])
  );
}

/** Origin of the server's post-apply repairs (sweep, restore). */
export const COMMENT_VALUE_SWEEP_ORIGIN = "comments-value-sweep";

/** Keys whose live value isn't a plain record (a type, text, binary, …). */
export function findStrayValueKeys(map: Y.Map<unknown>): string[] {
  return [...map._map.keys()].filter((key) => !holdsPlainValue(map, key));
}

export type StoredCheckOptions = {
  /** The server's clock, for the entry check's time bounds. */
  now: number;
  limits?: CommentLimits;
};

/**
 * Why `HOCUS_COMMENTS` forbids writing `value` under a key of `kind`, or
 * null. `readonly` refuses new heads and messages and message edits
 * (resolve, re-anchor and delete markers pass); `off` refuses every write
 * except a message's delete marker. Deleting a key is always allowed.
 */
export function modeProblem(
  kind: "t" | "a" | "s" | "m",
  value: unknown,
  mode: CommentsMode,
): string | null {
  const marker = kind === "m" && isDeleteMarker(value);
  if (mode === "off" && !marker) return "comments_off";
  if (mode === "readonly" && (kind === "t" || (kind === "m" && !marker)))
    return "comments_readonly";
  return null;
}

/** Structural equality of plain comment values (records, arrays, bytes). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array)
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
    );
  }
  return false;
}

/** Whether live counts are past a cap. */
export function overCaps(tally: CommentTally, limits: CommentLimits): boolean {
  if (
    tally.threads > limits.threads ||
    tally.messages > limits.messages ||
    tally.bytes > limits.bytes
  )
    return true;
  for (const count of tally.perThread.values())
    if (count > limits.messagesPerThread) return true;
  return false;
}

/**
 * Why the value `map` now holds at `key` must not stay, or null. The same
 * rules as the validator, read from the map after Yjs applied the update
 * rather than predicted from it: one plain record that passes the entry
 * check and, when it replaced `previous` (a live value), the overwrite
 * rules (heads are immutable; a message keeps its author and time).
 */
export function storedValueProblem(
  map: Y.Map<unknown>,
  key: string,
  previous: unknown,
  { now, limits = SERVER_LIMITS }: StoredCheckOptions,
): string | null {
  if (!holdsPlainValue(map, key)) return "not_a_record";
  const value = liveValue(map, key);
  if (value === undefined) return null;
  const reason = checkEntry(key, value, { limits, now });
  if (reason) return reason;
  // The same value again (Undo after a delete) is no overwrite.
  if (previous === undefined || sameValue(previous, value)) return null;
  const kind = parseKey(key)?.kind;
  if (kind === "t") return "head_overwrite";
  if (
    kind === "m" &&
    (authorId(previous) !== authorId(value) ||
      own(previous, "c") !== own(value, "c"))
  )
    return "message_overwrite";
  return null;
}

/** Keys whose stored value fails {@link storedValueProblem} (load time). */
export function findInvalidKeys(
  map: Y.Map<unknown>,
  options: StoredCheckOptions,
): string[] {
  return [...map._map.keys()].filter(
    (key) => storedValueProblem(map, key, undefined, options) !== null,
  );
}

/** What one post-apply repair changed: never any comment text. */
export type CommentRepair = {
  keys: string[];
  removed: number;
  restored: number;
  reasons: Record<string, number>;
};

/**
 * The backstop behind the validator, which does not rely on predicting
 * where Yjs puts a struct: after every transaction that changes the map,
 * each changed value is checked as stored ({@link storedValueProblem})
 * against the last value the server accepted for that key, which this
 * keeps itself (references to the map's own values, no copies): the
 * event's old value can't be trusted, since a forged struct can make Yjs
 * report an "add" over a live key. A value that fails is replaced by that
 * last accepted value, else deleted, in one transaction under
 * {@link COMMENT_VALUE_SWEEP_ORIGIN}. Only the changed keys are read, and
 * the observer runs only when the map changes, so a keystroke costs
 * nothing. Returns the unsubscribe.
 */
export function watchCommentValues(
  map: Y.Map<unknown>,
  onRepair: (repair: CommentRepair) => void,
  options: {
    now?: () => number;
    limits?: CommentLimits;
    /** `HOCUS_COMMENTS`, enforced as stored too (default `on`). */
    mode?: () => CommentsMode;
    /** Live counts kept by `trackComments` (observing first): caps. */
    tally?: CommentTally;
  } = {},
): () => void {
  const clock = options.now ?? Date.now;
  const limits = options.limits ?? SERVER_LIMITS;
  const modeOf = options.mode ?? (() => "on" as const);
  /** The last value accepted per key (valid at attach, or since). */
  const accepted = new Map<string, unknown>();
  for (const key of map._map.keys())
    if (
      storedValueProblem(map, key, undefined, { now: clock(), limits }) === null
    )
      accepted.set(key, liveValue(map, key));
  const observer = (event: Y.YMapEvent<unknown>) => {
    const repairing = event.transaction.origin === COMMENT_VALUE_SWEEP_ORIGIN;
    const check = { now: clock(), limits };
    const repairs: { key: string; restore: unknown; reason: string }[] = [];
    const mode = modeOf();
    /** Keys this transaction changed and the backstop let stand. */
    const kept: string[] = [];
    /** Each changed key's last accepted value, before this transaction. */
    const before = new Map<string, unknown>();
    for (const key of event.keysChanged) before.set(key, accepted.get(key));
    for (const key of event.keysChanged) {
      const value = liveValue(map, key);
      if (repairing || (value === undefined && holdsPlainValue(map, key))) {
        // Our own repair, or a deletion: take the map as it now is.
        if (value === undefined) accepted.delete(key);
        else accepted.set(key, value);
        continue;
      }
      const previous = accepted.get(key);
      // Unchanged (a losing concurrent write, a re-send): nothing to do.
      if (previous !== undefined && sameValue(previous, value)) continue;
      const kind = parseKey(key)?.kind;
      const reason =
        storedValueProblem(map, key, previous, check) ??
        (kind ? modeProblem(kind, value, mode) : null);
      if (!reason) {
        kept.push(key);
        continue;
      }
      repairs.push({ key, restore: previous, reason });
    }
    // Over a cap after it all (a value that slipped past the validator's
    // count): what this transaction grew there goes back, as the validator
    // would have refused it. Anchors and status never count, so a resolve
    // or re-anchor at the cap stays.
    const repaired = new Set(repairs.map((repair) => repair.key));
    const capped = options.tally
      ? capGrowth(map, kept, repaired, before, options.tally, limits)
      : null;
    for (const key of kept)
      if (capped?.has(key))
        repairs.push({ key, restore: accepted.get(key), reason: "over_cap" });
      else accepted.set(key, liveValue(map, key));
    if (repairs.length === 0) return;
    map.doc?.transact(() => {
      for (const { key, restore } of repairs)
        if (restore === undefined) map.delete(key);
        else map.set(key, restore);
    }, COMMENT_VALUE_SWEEP_ORIGIN);
    const reasons: Record<string, number> = Object.create(null);
    for (const { reason } of repairs)
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    const restored = repairs.filter(
      (repair) => repair.restore !== undefined,
    ).length;
    onRepair({
      keys: repairs.map((repair) => repair.key),
      removed: repairs.length - restored,
      restored,
      reasons,
    });
  };
  map.observe(observer);
  return () => map.unobserve(observer);
}

/**
 * Of `kept` (changed values the backstop let stand), those to revert at the
 * caps, as {@link countVerdict} decides: on the transaction's net change.
 * New heads go back when the heads grew in all and are past their cap; new
 * messages when the messages grew in all, or in their thread, past theirs;
 * heads and messages that grew when the bytes of heads and messages grew
 * and are past theirs. `before` holds every changed key's value before the
 * transaction; `repaired` keys go back anyway and count no change.
 */
function capGrowth(
  map: Y.Map<unknown>,
  kept: readonly string[],
  repaired: ReadonlySet<string>,
  before: ReadonlyMap<string, unknown>,
  tally: CommentTally,
  limits: CommentLimits,
): Set<string> {
  const back = new Set<string>();
  if (!overCaps(tally, limits)) return back;
  let threads = 0;
  let messages = 0;
  let grown = 0;
  const perThread = new Map<string, number>();
  for (const [key, previous] of before) {
    if (repaired.has(key)) continue;
    const parsed = parseKey(key);
    if (parsed?.kind !== "t" && parsed?.kind !== "m") continue;
    const next = liveValue(map, key);
    const delta = Number(next !== undefined) - Number(previous !== undefined);
    const change =
      (next === undefined ? 0 : entryBytes(key, next)) -
      (previous === undefined ? 0 : entryBytes(key, previous));
    if (change > 0) grown += change;
    if (parsed.kind === "t") threads += delta;
    else {
      messages += delta;
      perThread.set(parsed.tid, (perThread.get(parsed.tid) ?? 0) + delta);
    }
  }
  const headsOver = threads > 0 && tally.threads > limits.threads;
  const messagesOver = messages > 0 && tally.messages > limits.messages;
  const bytesOver = grown > 0 && tally.bytes > limits.bytes;
  for (const key of kept) {
    const parsed = parseKey(key);
    if (parsed?.kind !== "t" && parsed?.kind !== "m") continue;
    const previous = before.get(key);
    const next = liveValue(map, key);
    const added = previous === undefined;
    const countOver =
      parsed.kind === "t"
        ? headsOver
        : messagesOver ||
          ((perThread.get(parsed.tid) ?? 0) > 0 &&
            (tally.perThread.get(parsed.tid) ?? 0) > limits.messagesPerThread);
    const bytesGrew =
      bytesOver &&
      entryBytes(key, next) > (added ? 0 : entryBytes(key, previous));
    if ((added && countOver) || bytesGrew) back.add(key);
  }
  return back;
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
 * Keeps `tally` (`tallyComments(map)` when attached) equal to the map's
 * live counts, per changed key: it subtracts the value it counted for the
 * key and adds the one the map holds now. It never reads the event's old
 * value, which a forged struct can misreport (an "add" over a live key),
 * so the counts can't drift and never need a full recount. O(changed
 * keys) per transaction. Returns the unsubscribe.
 */
export function trackComments(
  map: Y.Map<unknown>,
  tally: CommentTally,
): () => void {
  const counted = new Map<string, unknown>();
  map.forEach((value, key) => {
    counted.set(key, value);
  });
  const observer = (event: Y.YMapEvent<unknown>) => {
    for (const key of event.keysChanged) {
      if (counted.has(key)) addEntry(tally, key, counted.get(key), -1);
      if (map.has(key)) {
        const value = map.get(key);
        addEntry(tally, key, value, 1);
        counted.set(key, value);
      } else counted.delete(key);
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
  /** Pending items that could be comment values: transient for an honest client. */
  | { ok: false; code: "comments_unresolved"; reason: "unresolved" }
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
  mode: CommentsMode;
  now: number;
  limits?: CommentLimits;
};

/** The live value a key holds on the server (`undefined` when none). */
function liveValue(map: Y.Map<unknown>, key: string): unknown {
  const item = map._map.get(key);
  if (!item || item.deleted || !(item.content instanceof Y.ContentAny))
    return undefined;
  return item.content.arr[0];
}

/** Own properties only: a value's prototype is never read. */
const own = (value: unknown, key: string): unknown =>
  isPlainRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;

const authorId = (value: unknown) => own(own(value, "au"), "id");

const isDeleteMarker = (value: unknown) => own(value, "del") === true;

const UNRESOLVED: CommentVerdict = {
  ok: false,
  code: "comments_unresolved",
  reason: "unresolved",
};

const refuse = (reason: string): CommentVerdict => ({
  ok: false,
  code: "schema_rejected",
  reason,
});

/** Why `changes` must be refused, or what they add, for the rate limits. */
export function validateCommentChanges(
  changes: CommentChanges,
  { map, tally, mode, now, limits = SERVER_LIMITS }: ValidateContext,
): CommentVerdict {
  if (changes.forged > 0) return refuse("forged_overlap");
  if (changes.unresolvedValues > 0) return UNRESOLVED;
  // The value each key holds after the update (the largest, when one
  // update writes a key twice), or null when the update leaves it deleted.
  const after = new Map<string, unknown>();
  /**
   * Message keys any write of this update sets to a new non-marker value:
   * what the rate counts. Not read from `after`, which keeps the largest
   * write per key: a big delete marker written before the real message
   * would hide it from the rate.
   */
  const rated = new Set<string>();
  for (const { item, placement } of changes.writes) {
    if (!placement.top) return refuse("nested");
    const { key } = placement;
    if (key === undefined) return UNRESOLVED;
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
    const previous = liveValue(map, key);
    // Writing back the same value changes nothing, whatever the mode: an
    // offline delete, then Undo, reaches the server as one sync step 2
    // that deletes the live head and sets it again, exactly as it was.
    const unchanged = previous !== undefined && sameValue(previous, value);
    if (!unchanged) {
      const forbidden = modeProblem(parsed.kind, value, mode);
      if (forbidden) return refuse(forbidden);
    }
    if (previous !== undefined && !unchanged) {
      if (parsed.kind === "t") return refuse("head_overwrite");
      if (
        parsed.kind === "m" &&
        (authorId(previous) !== authorId(value) ||
          own(previous, "c") !== own(value, "c"))
      )
        return refuse("message_overwrite");
    }
    if (parsed.kind === "m" && !unchanged && !isDeleteMarker(value))
      rated.add(key);
    // Counted live even if the update's own delete set removes it: if Yjs
    // throws partway through the update, its delete set never applies.
    const kept = after.get(key);
    if (kept == null || entryBytes(key, value) > entryBytes(key, kept))
      after.set(key, value);
  }
  for (const key of changes.deletedKeys)
    if (!after.has(key)) after.set(key, null);
  return countVerdict(after, rated, map, tally, limits);
}

/**
 * Applies the update's net change per key to the live counts. A cap refuses
 * only an update that grows threads, messages (in all or in one thread) or
 * the bytes of heads and messages; anchors and status overwrites never do,
 * so a re-anchor or a resolve always passes.
 *
 * `after`: per touched key, the value it holds after the update, or `null`
 * when the update leaves it deleted (a map key shows its newest item, so a
 * deleted newest item hides the key). `rated`: the message keys the rate
 * counts as new or edited messages.
 */
function countVerdict(
  after: Map<string, unknown>,
  rated: ReadonlySet<string>,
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
      if (rated.has(key)) newMessages += 1;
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
  writer: object | null = null,
): { changes: CommentChanges; ds: UpdateDeleteSet } {
  const { structs, ds } = Y.decodeUpdate(update);
  // Yjs keeps one block per client: never check structs it would drop.
  if (hasRepeatedClientBlock(update, structs))
    throw new Error("repeated client block");
  const items = structs.filter(
    (struct): struct is Y.Item => struct instanceof Y.Item,
  );
  const rootOfType = createTypeRootLookup();
  const placeOf = createRootResolver(structs, document, rootOfType);
  const changes = emptyCommentChanges();
  // Clocks the server holds, rewritten elsewhere: the guard's overlap rule.
  if (hasConflictingOverlap(structs, document, writer)) changes.forged += 1;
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
 * `writer` is the sender, as the guard's overlap check takes it.
 */
export function checkCommentUpdate(
  update: Uint8Array,
  document: Y.Doc,
  options: {
    mode?: CommentsMode;
    now: number;
    limits?: CommentLimits;
    writer?: object | null;
  },
): CommentVerdict {
  let collected: ReturnType<typeof collectCommentChanges>;
  try {
    collected = collectCommentChanges(update, document, options.writer);
  } catch {
    return refuse("malformed");
  }
  const map = document.getMap<unknown>(COMMENTS_ROOT);
  return validateCommentChanges(collected.changes, {
    map,
    tally: tallyComments(map),
    mode: options.mode ?? "on",
    now: options.now,
    limits: options.limits,
  });
}
