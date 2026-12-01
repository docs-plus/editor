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
 */
import type * as Y from "yjs";

import { checkEntry } from "@/lib/comments/entry-check";
import { CLIENT_LIMITS, type CommentLimits } from "@/lib/comments/limits";
import { countComments, overCap } from "@/lib/comments/measure";
import { parseKey, threadKey } from "@/lib/comments/model";

/** Anything shaped like a comments `Y.Map`. */
export interface KeyedMap {
  has(key: string): boolean;
  forEach(fn: (value: unknown, key: string) => void): void;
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
 * stays within `limits`; keys that appeared meanwhile are skipped. Returns
 * the keys it set, or `"over_cap"` and sets nothing.
 */
export function bringBackComments(
  map: Y.Map<unknown>,
  missing: Map<string, unknown>,
  limits: CommentLimits = CLIENT_LIMITS,
): string[] | "over_cap" {
  const adds = [...missing].filter(([key]) => !map.has(key));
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
