/**
 * The Hocus operator listener (comments design §7.6): a second `Bun.serve`
 * on a Unix socket, never on a TCP port, so nothing on the network (and
 * no Traefik route) can reach it.
 *
 * It starts only when `HOCUS_ADMIN_SOCKET` (an absolute path in a private
 * directory: owned by this user, no group or other write, created 0700
 * when missing) and a token of at least 32 characters are set: from an
 * owner-only file (`HOCUS_ADMIN_TOKEN_FILE`, mode 0600 or stricter, so it
 * never sits in PM2's environment) or `HOCUS_ADMIN_TOKEN`. The socket is
 * created owner-only (0600); every request needs `Authorization: Bearer
 * <token>` and is logged (`hocus_admin_request`), never with the token.
 * Any setup problem is logged and refused: Hocus keeps serving without it.
 *
 * Routes:
 *   GET /ping: answers `{ ok: true }` (the post-deploy check).
 *   DELETE /shares/<share-id>/comments/<thread-id>
 *     deletes the thread's keys through the server's document, so open
 *     clients receive the deletion and the stored state loses it.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  type Stats,
  unlinkSync,
} from "node:fs";
import path from "node:path";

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
    if (pathname === "/ping" && request.method === "GET") {
      log(200);
      return json(200, { ok: true });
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
 * Longest socket path accepted, in bytes: `sun_path` holds 104 bytes on
 * macOS and 108 on Linux, its NUL included.
 */
export const MAX_SOCKET_PATH_BYTES = 103;

/** A setup problem: logged as a refusal, never thrown out of Hocus. */
class AdminRefusal extends Error {}

const currentUid = (): number => process.getuid?.() ?? -1;

/** Mode bits that let group or others write (or, for secrets, read). */
const GROUP_OTHER_WRITE = 0o022;
const GROUP_OTHER_ANY = 0o077;

function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Why `dir` can't hold the operator socket, or null: it must be a real
 * directory (not a symlink) owned by `uid`, with no group or other write
 * bit, so nobody else can swap the socket or race its `chmod`.
 */
export function privateDirProblem(
  dir: string,
  uid = currentUid(),
): string | null {
  const stats = lstatOrNull(dir);
  if (!stats) return `${JSON.stringify(dir)} does not exist`;
  if (!stats.isDirectory())
    return `${JSON.stringify(dir)} is not a directory (or is a symlink)`;
  if (stats.uid !== uid)
    return `${JSON.stringify(dir)} is owned by uid ${stats.uid}, not ${uid}`;
  if (stats.mode & GROUP_OTHER_WRITE)
    return `${JSON.stringify(dir)} is writable by group or others (mode ${(stats.mode & 0o777).toString(8)})`;
  return null;
}

/** Why `socketPath` can't be used, or null (shape only, no file access). */
export function socketPathProblem(socketPath: string): string | null {
  if (socketPath.startsWith("\0") || socketPath.startsWith("@"))
    return "abstract socket names are not accepted";
  if (!path.isAbsolute(socketPath)) return "the path must be absolute";
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES)
    return `the path is longer than ${MAX_SOCKET_PATH_BYTES} bytes`;
  return null;
}

/**
 * The operator token: from `tokenFile` (a regular file owned by this user,
 * no group or other bits) or else `token`. Throws why when neither gives
 * one of at least {@link MIN_ADMIN_TOKEN_LENGTH} characters.
 */
export function readAdminToken(
  { token, tokenFile }: { token?: string; tokenFile?: string },
  uid = currentUid(),
): string {
  let value = token?.trim() ?? "";
  const file = tokenFile?.trim();
  if (file) {
    const stats = lstatOrNull(file);
    if (!stats)
      throw new AdminRefusal(
        `token file ${JSON.stringify(file)} does not exist`,
      );
    if (!stats.isFile())
      throw new AdminRefusal(
        `token file ${JSON.stringify(file)} is not a regular file`,
      );
    if (stats.uid !== uid)
      throw new AdminRefusal(
        `token file ${JSON.stringify(file)} is owned by uid ${stats.uid}, not ${uid}`,
      );
    if (stats.mode & GROUP_OTHER_ANY)
      throw new AdminRefusal(
        `token file ${JSON.stringify(file)} is readable by group or others (mode ${(stats.mode & 0o777).toString(8)}; use 0600)`,
      );
    value = readFileSync(file, "utf8").trim();
  }
  if (value.length < MIN_ADMIN_TOKEN_LENGTH)
    throw new AdminRefusal(
      `the token (HOCUS_ADMIN_TOKEN_FILE or HOCUS_ADMIN_TOKEN) must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters`,
    );
  return value;
}

/** Whether something accepts connections on the socket at `socketPath`. */
async function socketIsLive(socketPath: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({
      unix: socketPath,
      socket: { data() {} },
    });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

/** The socket's private directory, created 0700 when it is missing. */
function ensurePrivateDir(dir: string): void {
  if (!lstatOrNull(dir)) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      throw new AdminRefusal(
        `cannot create ${JSON.stringify(dir)}: ${(error as Error).message}`,
      );
    }
  }
  const problem = privateDirProblem(dir);
  if (problem) throw new AdminRefusal(problem);
}

/** Removes a stale socket of ours at `socketPath`; refuses anything else. */
async function clearStaleSocket(socketPath: string): Promise<void> {
  const stats = lstatOrNull(socketPath);
  if (!stats) return;
  if (!stats.isSocket())
    throw new AdminRefusal(
      `${JSON.stringify(socketPath)} exists and is not a socket (a symlink or a file is never replaced)`,
    );
  if (stats.uid !== currentUid())
    throw new AdminRefusal(
      `${JSON.stringify(socketPath)} belongs to another user`,
    );
  if (await socketIsLive(socketPath))
    throw new AdminRefusal(
      `another process is listening on ${JSON.stringify(socketPath)}`,
    );
  unlinkSync(socketPath);
}

export type AdminListenerConfig = {
  socketPath?: string;
  token?: string;
  tokenFile?: string;
};

/**
 * Starts the listener, or returns null when it is off; any problem is
 * logged as a refusal and Hocus carries on without it (never a crash, so
 * PM2 never crash-loops on a misconfigured socket).
 */
export async function startAdminListener(
  { socketPath, token, tokenFile }: AdminListenerConfig,
  actions: AdminActions,
): Promise<AdminListener | null> {
  const target = socketPath?.trim();
  if (!target) return null;
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const secret = readAdminToken({ token, tokenFile });
    const shape = socketPathProblem(target);
    if (shape) throw new AdminRefusal(shape);
    ensurePrivateDir(path.dirname(target));
    await clearStaleSocket(target);
    // Owner-only from the start: no window where others could connect.
    const umask = process.umask(0o077);
    try {
      server = Bun.serve({
        unix: target,
        fetch: createAdminHandler(secret, actions),
      });
    } finally {
      process.umask(umask);
    }
    chmodSync(target, 0o600);
  } catch (error) {
    server?.stop(true);
    console.error(
      `[hocus] admin socket refused: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
  console.log(`[hocus] admin socket listening on ${target}`);
  const listening = server;
  return {
    path: target,
    stop() {
      listening.stop(true);
      try {
        unlinkSync(target);
      } catch {
        // Already gone.
      }
    },
  };
}
