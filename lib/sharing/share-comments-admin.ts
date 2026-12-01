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

export type AdminCallOutcome =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string };

/** Where to reach Hocus's operator socket, and with what token. */
export type AdminConnection = { socket: string; token: string };

/**
 * The operator socket's settings from the environment, the same ones Hocus
 * runs with: `HOCUS_ADMIN_SOCKET` and the token from `HOCUS_ADMIN_TOKEN_FILE`
 * (checked owner-only) or `HOCUS_ADMIN_TOKEN`. Throws why when unusable.
 */
export function adminConnectionFromEnv(
  env: Record<string, string | undefined>,
): AdminConnection {
  const socket = env.HOCUS_ADMIN_SOCKET?.trim();
  if (!socket)
    throw new Error(
      "needs HOCUS_ADMIN_SOCKET and HOCUS_ADMIN_TOKEN_FILE (or HOCUS_ADMIN_TOKEN), the same values Hocus runs with",
    );
  const token = readAdminToken({
    token: env.HOCUS_ADMIN_TOKEN,
    tokenFile: env.HOCUS_ADMIN_TOKEN_FILE,
  });
  return { socket, token };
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
