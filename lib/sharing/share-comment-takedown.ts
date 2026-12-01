/**
 * Operator removal of one comment thread from a share (comments design
 * §7.6, `share-admin delete-comment`). The deletion is a server write on
 * the share's document through a Hocuspocus direct connection: open
 * clients receive it like any update, and it is stored at once, so the
 * thread is gone from the stored state too. Reached only through the
 * operator socket (`lib/security/hocus-admin.ts`).
 */
import type { Database } from "bun:sqlite";

import type { Hocuspocus } from "@hocuspocus/server";
import type * as Y from "yjs";

import { COMMENTS_ROOT, parseKey } from "@/lib/comments/model";
import { documentExists } from "@/lib/security/activity-store";
import type { DeleteCommentResult } from "@/lib/security/hocus-admin";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { getShare } from "@/lib/sharing/share-store";

/** Context of the operator's direct connections: hooks skip their counters. */
export const OPERATOR_CONTEXT = { operator: true } as const;

export const isOperatorContext = (context: unknown): boolean =>
  (context as { operator?: unknown } | undefined)?.operator === true;

/** Deletes every key of thread `tid` (head, anchors, status, messages). */
export function deleteThreadKeys(map: Y.Map<unknown>, tid: string): number {
  const keys = [...map.keys()].filter((key) => parseKey(key)?.tid === tid);
  for (const key of keys) map.delete(key);
  return keys.length;
}

export async function deleteShareComment(
  hocuspocus: Hocuspocus,
  db: Database,
  shareId: string,
  tid: string,
): Promise<DeleteCommentResult> {
  const share = getShare(db, shareId);
  if (!share) return { kind: "missing-share" };
  if (share.status === "ended") return { kind: "share-ended" };
  const name = shareDocumentName(shareId);
  // Never create a document for a share that has never stored one.
  if (!hocuspocus.documents.has(name) && !documentExists(db, name))
    return { kind: "missing-thread" };
  const connection = await hocuspocus.openDirectConnection(
    name,
    OPERATOR_CONTEXT,
  );
  let removed = 0;
  try {
    await connection.transact((document) => {
      removed = deleteThreadKeys(document.getMap(COMMENTS_ROOT), tid);
    });
  } finally {
    // Stores now; unloads only when no client is connected.
    await connection.disconnect();
  }
  return removed > 0
    ? { kind: "deleted", removed }
    : { kind: "missing-thread" };
}
