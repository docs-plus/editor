/**
 * The Hocus operator listener (comments design §7.6): a second `Bun.serve`
 * on a Unix socket, never on a TCP port, so nothing on the network (and
 * no Traefik route) can reach it. It starts only when both
 * `HOCUS_ADMIN_SOCKET` and a `HOCUS_ADMIN_TOKEN` of at least 32 characters
 * are set; the socket file is created owner-only (0600) and every request
 * needs `Authorization: Bearer <token>`. Every request is logged
 * (`hocus_admin_request`), never with the token.
 *
 * Routes:
 *   DELETE /shares/<share-id>/comments/<thread-id>
 *     deletes the thread's keys through the server's document, so open
 *     clients receive the deletion and the stored state loses it.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, unlinkSync } from "node:fs";

import { ID_PATTERN } from "@/lib/comments/model";
import { logAbuseEvent } from "@/lib/security/abuse-log";
import { isShareId } from "@/lib/sharing/share-name";

/** Shortest operator token accepted (a 32-byte random token is 43 base64url). */
export const MIN_ADMIN_TOKEN_LENGTH = 32;

export type DeleteCommentResult =
  | { kind: "deleted"; removed: number }
  | { kind: "missing-share" }
  | { kind: "share-ended" }
  | { kind: "missing-thread" };

export type AdminActions = {
  deleteComment(
    shareId: string,
    threadId: string,
  ): Promise<DeleteCommentResult>;
};

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time comparison of the presented bearer token. */
function authorized(header: string | null, expected: Buffer): boolean {
  const presented = header?.startsWith("Bearer ") ? header.slice(7) : "";
  return timingSafeEqual(digest(presented), expected);
}

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

const COMMENT_ROUTE = /^\/shares\/([^/]+)\/comments\/([^/]+)$/;

/** The listener's request handler; logs one line per request. */
export function createAdminHandler(
  token: string,
  actions: AdminActions,
): (request: Request) => Promise<Response> {
  const expected = digest(token);
  return async (request) => {
    const { pathname } = new URL(request.url);
    const log = (status: number, fields: Record<string, unknown> = {}) =>
      logAbuseEvent("hocus_admin_request", {
        method: request.method,
        // Paths carry only ids we check; cut anything else short.
        path: pathname.slice(0, 120),
        status,
        ...fields,
      });
    if (!authorized(request.headers.get("authorization"), expected)) {
      log(401);
      return json(401, { error: "unauthorized" });
    }
    const match = COMMENT_ROUTE.exec(pathname);
    if (!match) {
      log(404);
      return json(404, { error: "not_found" });
    }
    if (request.method !== "DELETE") {
      log(405);
      return json(405, { error: "method_not_allowed" });
    }
    const [, shareId, threadId] = match;
    if (!isShareId(shareId) || !ID_PATTERN.test(threadId)) {
      log(400);
      return json(400, { error: "bad_id" });
    }
    const ids = { share_id: shareId, thread_id: threadId };
    let result: DeleteCommentResult;
    try {
      result = await actions.deleteComment(shareId, threadId);
    } catch (error) {
      log(500, { ...ids, error: String(error).slice(0, 200) });
      return json(500, { error: "failed" });
    }
    const status = result.kind === "deleted" ? 200 : 404;
    log(status, { ...ids, result: result.kind });
    return json(status, result);
  };
}

export type AdminListener = { path: string; stop(): void };

/**
 * Starts the listener, or returns null (and says why on stderr) when it is
 * off or misconfigured. A stale socket file from an earlier run is
 * replaced; any other file at the path is left alone and refused.
 */
export function startAdminListener(
  socketPath: string | undefined,
  token: string | undefined,
  actions: AdminActions,
): AdminListener | null {
  const path = socketPath?.trim();
  if (!path) return null;
  if (!token || token.trim().length < MIN_ADMIN_TOKEN_LENGTH) {
    console.error(
      `[hocus] admin socket refused: HOCUS_ADMIN_TOKEN must be set (at least ${MIN_ADMIN_TOKEN_LENGTH} characters)`,
    );
    return null;
  }
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) {
      console.error(
        `[hocus] admin socket refused: ${JSON.stringify(path)} exists and is not a socket`,
      );
      return null;
    }
    unlinkSync(path);
  }
  // Owner-only from the start: no window where others could connect.
  const umask = process.umask(0o077);
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      unix: path,
      fetch: createAdminHandler(token.trim(), actions),
    });
  } finally {
    process.umask(umask);
  }
  chmodSync(path, 0o600);
  console.log(`[hocus] admin socket listening on ${path}`);
  return {
    path,
    stop() {
      server.stop(true);
      try {
        unlinkSync(path);
      } catch {
        // Already gone.
      }
    },
  };
}
