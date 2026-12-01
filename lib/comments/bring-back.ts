/**
 * "Also bring back deleted comments" (comments design C8, §6.4): a version
 * restore touches only the text by default. With the option, the comment
 * keys the version has and the document lacks now are set again. It only
 * adds: a key that exists now (an edit, a "Reply deleted" marker, a newer
 * status) is never overwritten, so a leaked link can't use a restore to
 * erase or rewrite the discussion.
 *
 * Agreement with the validator: only entries that pass `checkEntry` (the
 * validator's per-entry half) come back, only for threads whose head the
 * result has (no orphans), and only when the result stays within the
 * client caps (`overCap`), which sit below the server's.
 *
 * Who may (#372 review, §7.4): a thread whose head someone else wrote
 * comes back only for the sharer or the owner of a Local document
 * (`canManageAll`), as for delete, so a restore can't undo a moderation
 * delete or an operator's takedown. On a live share, at most the server's
 * per-minute numbers come back in one restore (`SERVER_RATES`), newest
 * threads first; a thread longer than what's left comes back in part
 * (its opening message and newest replies). Comments this connection
 * posted in the same minute still count on the server, so a share can
 * pause briefly on `comment_rate` and recover; the copy says "a minute".
 */
import type * as Y from "yjs";

import { checkEntry } from "@/lib/comments/entry-check";
import {
  CLIENT_LIMITS,
  type CommentLimits,
  SERVER_RATES,
} from "@/lib/comments/limits";
import { countComments, overCap } from "@/lib/comments/measure";
import { messageKey, parseKey, threadKey } from "@/lib/comments/model";

/** Anything shaped like a comments `Y.Map`. */
export interface KeyedMap {
  has(key: string): boolean;
  get(key: string): unknown;
  forEach(fn: (value: unknown, key: string) => void): void;
}

/** What may come back for this person in this document. */
export interface BringBackPlan {
  /** The entries to set again. */
  keys: Map<string, unknown>;
  /** Threads by others left out: only the sharer restores those. */
  others: number;
  /** Threads left out on a live share past the server's rates. */
  overRate: number;
  /** Long threads brought back in part (the rest on a later restore). */
  partial: number;
}

type Head = { c?: unknown; au?: { id?: unknown } };

/**
 * `missing` narrowed to what this person may bring back: their own
 * threads (any thread with `manageAll`), and on a `live` share no more
 * threads and messages than the server takes in a minute.
 */
export function planBringBack(
  missing: Map<string, unknown>,
  now: KeyedMap,
  who: { myId: string; manageAll: boolean; live: boolean },
): BringBackPlan {
  const groups = new Map<string, [string, unknown][]>();
  for (const [key, value] of missing) {
    const parsed = parseKey(key);
    if (!parsed) continue;
    const group = groups.get(parsed.tid) ?? [];
    group.push([key, value]);
    groups.set(parsed.tid, group);
  }
  const headOf = (tid: string) =>
    (missing.get(threadKey(tid)) ?? now.get(threadKey(tid))) as
      | Head
      | undefined;
  let others = 0;
  const allowed: [string, [string, unknown][]][] = [];
  for (const [tid, entries] of groups) {
    if (!who.manageAll && headOf(tid)?.au?.id !== who.myId) others++;
    else allowed.push([tid, entries]);
  }
  // Newest first, so a capped restore brings back the latest discussion.
  allowed.sort(
    ([a], [b]) => Number(headOf(b)?.c ?? 0) - Number(headOf(a)?.c ?? 0),
  );
  const keys = new Map<string, unknown>();
  let threads = 0;
  let messages = 0;
  let overRate = 0;
  let partial = 0;
  for (const [tid, entries] of allowed) {
    const parts = entries.filter(([k]) => !k.startsWith("m:"));
    const msgs = entries.filter(([k]) => k.startsWith("m:"));
    const newThreads = parts.filter(([k]) => k.startsWith("t:")).length;
    const room = SERVER_RATES.messages - messages;
    const fits = threads + newThreads <= SERVER_RATES.threads;
    if (!who.live || (fits && msgs.length <= room)) {
      threads += newThreads;
      messages += msgs.length;
      for (const [key, value] of entries) keys.set(key, value);
      continue;
    }
    if (!fits || room < 1) {
      overRate++;
      continue;
    }
    // A thread longer than what's left: its opening message and the newest
    // replies now, the rest on a later restore (the head will be there).
    const opening = messageKey(tid, tid);
    const byNewest = msgs
      .filter(([k]) => k !== opening)
      .sort(
        ([, a], [, b]) =>
          Number((b as Head).c ?? 0) - Number((a as Head).c ?? 0),
      );
    const first = msgs.filter(([k]) => k === opening);
    const taken = [...first, ...byNewest].slice(0, room);
    threads += newThreads;
    messages += taken.length;
    partial++;
    for (const [key, value] of [...parts, ...taken]) keys.set(key, value);
  }
  return { keys, others, overRate, partial };
}

/**
 * The version's comment entries that `now` lacks, valid and with a thread
 * head in the version or now. `version` is a decoded version's root map.
 */
export function missingComments(
  version: KeyedMap,
  now: KeyedMap,
  clock: number = Date.now(),
): Map<string, unknown> {
  const missing = new Map<string, unknown>();
  version.forEach((value, key) => {
    if (now.has(key)) return;
    if (checkEntry(key, value, { limits: CLIENT_LIMITS, now: clock })) return;
    missing.set(key, value);
  });
  for (const key of [...missing.keys()]) {
    const parsed = parseKey(key);
    if (!parsed || parsed.kind === "t") continue;
    const head = threadKey(parsed.tid);
    if (!missing.has(head) && !now.has(head)) missing.delete(key);
  }
  return missing;
}

/** Comments the option brings back (§11.10's "(4)"): messages, not markers. */
export function deletedCommentCount(missing: Map<string, unknown>): number {
  let count = 0;
  for (const [key, value] of missing) {
    if (parseKey(key)?.kind !== "m") continue;
    if ((value as { del?: unknown }).del === true) continue;
    count++;
  }
  return count;
}

/**
 * Sets `missing` in `map`, inside the caller's transaction, if the result
 * stays within `limits`. Checked again against the map as it is now: keys
 * that appeared meanwhile are skipped, and so is an entry whose thread
 * head is no longer in the map or the adds (no orphans). Returns the keys
 * it set, or `"over_cap"` and sets nothing.
 */
export function bringBackComments(
  map: Y.Map<unknown>,
  missing: Map<string, unknown>,
  limits: CommentLimits = CLIENT_LIMITS,
): string[] | "over_cap" {
  const fresh = [...missing].filter(([key]) => !map.has(key));
  const heads = new Set(
    fresh.filter(([key]) => key.startsWith("t:")).map(([key]) => key),
  );
  const adds = fresh.filter(([key]) => {
    const parsed = parseKey(key);
    if (!parsed || parsed.kind === "t") return true;
    const head = threadKey(parsed.tid);
    return heads.has(head) || map.has(head);
  });
  const after = countComments({
    forEach(fn) {
      map.forEach((value, key) => {
        fn(value, key);
      });
      for (const [key, value] of adds) fn(value, key);
    },
  });
  if (overCap(after, limits)) return "over_cap";
  for (const [key, value] of adds) map.set(key, value);
  return adds.map(([key]) => key);
}
