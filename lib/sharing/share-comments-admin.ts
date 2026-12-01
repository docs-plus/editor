/**
 * `share-admin comments <share-id>` (comments design §7.6, P4.2f-2): the
 * threads of a share's stored document for an operator reviewing a report,
 * with authors, times and the first 80 characters of each message. Reads
 * the last stored state (Hocus stores a few seconds after an edit), and
 * never writes.
 */
import type { Database } from "bun:sqlite";

import * as Y from "yjs";

import { listThreads } from "@/lib/comments/list-threads";
import { isDeletedMessage } from "@/lib/comments/model";
import { readDocumentState } from "@/lib/sharing/share-admin";

/** Characters of a quote or message shown per line. */
export const COMMENT_PREVIEW_CHARS = 80;

export type CommentListingMessage = {
  mid: string;
  author: { id: string; name: string };
  created: number;
  edited: number | null;
  deleted: boolean;
  /** The first 80 characters, one line; empty for a deleted message. */
  preview: string;
};

export type CommentListingThread = {
  tid: string;
  author: { id: string; name: string };
  created: number;
  resolved: boolean;
  detached: boolean;
  quote: string;
  messages: CommentListingMessage[];
};

export type CommentListing = {
  threads: CommentListingThread[];
  /** Keys whose thread head is gone (Hocus drops them at its next load). */
  orphans: number;
};

const preview = (text: string) =>
  text.replace(/\s+/g, " ").trim().slice(0, COMMENT_PREVIEW_CHARS);

/** The share's threads, or null when it has no stored document. */
export function listShareComments(
  db: Database,
  shareId: string,
): CommentListing | null {
  const state = readDocumentState(db, shareId);
  if (!state) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const { threads, orphans } = listThreads(doc);
    return {
      orphans: orphans.length,
      threads: threads.map((thread) => ({
        tid: thread.tid,
        author: { id: thread.head.au.id, name: thread.head.au.n },
        created: thread.head.c,
        resolved: thread.status?.r === true,
        detached: thread.detached,
        quote: preview(thread.head.q),
        messages: thread.messages.map((message) => ({
          mid: message.mid,
          author: { id: message.au.id, name: message.au.n },
          created: message.c,
          edited: isDeletedMessage(message) ? null : (message.ed ?? null),
          deleted: isDeletedMessage(message),
          preview: isDeletedMessage(message) ? "" : preview(message.b),
        })),
      })),
    };
  } finally {
    doc.destroy();
  }
}
