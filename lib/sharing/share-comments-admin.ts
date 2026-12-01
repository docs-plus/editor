/**
 * `share-admin comments <share-id>` (comments design §7.6, P4.2f-2): the
 * threads of a share's stored document for an operator reviewing a report,
 * with authors, times and the first 80 characters of each message. Reads
 * the last stored state (Hocus stores a few seconds after an edit), and
 * never writes.
 */
import type { Database } from "bun:sqlite";

import * as Y from "yjs";

import { SERVER_LIMITS } from "@/lib/comments/limits";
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

/**
 * Stored values are stranger-written, and nothing checks them while
 * `HOCUS_COMMENTS` is off (or for documents stored before it was on):
 * every field is read as possibly missing or of the wrong type, and text
 * is cut to the validator's limits. The CLI still prints it through
 * `oneLine`.
 */
const textOf = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : "";

/** A time `Date` can print (±8.64e15 ms), else 0 (shown as "-"). */
const timeOf = (value: unknown) =>
  typeof value === "number" && Math.abs(value) <= 8.64e15 ? value : 0;

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** Ids are 22 characters (`ID_PATTERN`); names are capped like the validator's. */
const authorOf = (value: unknown) => ({
  id: textOf(fieldOf(value, "id"), 22),
  name: textOf(fieldOf(value, "n"), SERVER_LIMITS.name),
});

const preview = (text: unknown) =>
  textOf(text, SERVER_LIMITS.body)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, COMMENT_PREVIEW_CHARS);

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
        author: authorOf(fieldOf(thread.head, "au")),
        created: timeOf(fieldOf(thread.head, "c")),
        resolved: thread.status?.r === true,
        detached: thread.detached,
        quote: preview(fieldOf(thread.head, "q")),
        messages: thread.messages.map((message) => ({
          mid: message.mid,
          author: authorOf(message.au),
          created: timeOf(message.c),
          edited: isDeletedMessage(message)
            ? null
            : timeOf(fieldOf(message, "ed")) || null,
          deleted: isDeletedMessage(message),
          preview: isDeletedMessage(message) ? "" : preview(message.b),
        })),
      })),
    };
  } finally {
    doc.destroy();
  }
}
