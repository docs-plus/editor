/**
 * `share-admin comments <share-id>` (comments design §7.6, P4.2f-2): the
 * threads of a share's stored document for an operator reviewing a report,
 * with authors, times and the first 80 characters of each message. Reads
 * the last stored state (Hocus stores a few seconds after an edit), and
 * never writes.
 */
import type { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import path from "node:path";

import * as Y from "yjs";

import { SERVER_LIMITS } from "@/lib/comments/limits";
import { listThreads } from "@/lib/comments/list-threads";
import { isDeletedMessage } from "@/lib/comments/model";
import {
  privateDirProblem,
  readAdminToken,
  socketPathProblem,
} from "@/lib/security/hocus-admin";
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

export type AdminCallOutcome =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string };

/** Where to reach Hocus's operator socket, and with what token. */
export type AdminConnection = { socket: string; token: string };

/**
 * The operator socket's settings from the environment, the same ones Hocus
 * runs with: `HOCUS_ADMIN_SOCKET` and the token read from
 * `HOCUS_ADMIN_TOKEN_FILE` (owner-only, no symlinks; the only source of the
 * token). Throws why when unusable.
 */
export function adminConnectionFromEnv(
  env: Record<string, string | undefined>,
): AdminConnection {
  const socket = env.HOCUS_ADMIN_SOCKET?.trim();
  const tokenFile = env.HOCUS_ADMIN_TOKEN_FILE?.trim();
  if (!socket || !tokenFile)
    throw new Error(
      "needs HOCUS_ADMIN_SOCKET and HOCUS_ADMIN_TOKEN_FILE, the same values Hocus runs with",
    );
  return { socket, token: readAdminToken(tokenFile) };
}

/**
 * Why the token must not be sent to `socket`, or null: it must be a socket
 * owned by this user, in a private directory, so nobody else can stand in
 * for Hocus and collect the token.
 */
export function adminSocketProblem(
  socket: string,
  uid = process.getuid?.() ?? -1,
): string | null {
  const shape = socketPathProblem(socket);
  if (shape) return shape;
  const dir = privateDirProblem(path.dirname(socket), uid);
  if (dir) return dir;
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(socket);
  } catch {
    return `no socket at ${JSON.stringify(socket)} (is Hocus running with sharing on?)`;
  }
  if (!stats.isSocket()) return `${JSON.stringify(socket)} is not a socket`;
  if (stats.uid !== uid)
    return `${JSON.stringify(socket)} is owned by uid ${stats.uid}, not ${uid}`;
  return null;
}

/**
 * One call to Hocus's operator socket, after {@link adminSocketProblem}
 * passes: the deletion must go through the server's document so open
 * clients receive it; writing the database directly would be overwritten
 * by the next store.
 */
export async function callAdmin(
  { socket, token }: AdminConnection,
  method: "GET" | "DELETE",
  pathname: string,
): Promise<AdminCallOutcome> {
  const problem = adminSocketProblem(socket);
  if (problem) throw new Error(problem);
  const response = await fetch(`http://localhost${pathname}`, {
    method,
    unix: socket,
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (response.ok) return { ok: true, body };
  return {
    ok: false,
    status: response.status,
    error: String(body.kind ?? body.error ?? "failed"),
  };
}

export const commentPath = (shareId: string, tid: string) =>
  `/shares/${encodeURIComponent(shareId)}/comments/${encodeURIComponent(tid)}`;
