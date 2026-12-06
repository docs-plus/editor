/**
 * The share client (plan §5.4, P4.4, W10; details spec §8.2;
 * `lib/platform/share-service.ts`): one implementation of going live,
 * joining and managing a share, for both hosts.
 *
 * - **Desktop** runs it in main (`desktop/main/share-service.ts`), through
 *   `net.fetch`, over the storage worker's `remotes` with secrets sealed by
 *   `safeStorage`, so the owner secret never reaches a renderer.
 * - **The web library** (W10) runs it in the page, through `fetch`, over
 *   IndexedDB's `remotes` (`IdbSecretStore`), unsealed (web library §8.2:
 *   any key would sit on the same origin).
 *
 * **Secrets** (seam S1): fresh `e` and owner secrets from the platform
 * CSPRNG (`share-keys.ts`), tokens derived with HKDF, and only the three
 * SHA-256 hashes sent to the server.
 *
 * **Going live** (the link appears only once the share is committed):
 * 1. `begin`: fresh secrets, then `POST /api/shares` with the three hashes
 *    and the document's lineage. The server mints `share_id` and holds a
 *    **pending** share. It is recorded at once as a `pending` row with its
 *    secrets, then the holder gets the edit token and the server's
 *    document name for its upload (P4.4b).
 * 2. The holder uploads the document over its provider. The server's first
 *    store commits the share.
 * 3. `commit`: polls `…/status` with the owner token until it reads
 *    `committed`, and only then turns the row `live`: the link exists from
 *    here on.
 * 4. `cancel` (Cancel, a failed upload, a closed window or tab) and
 *    `recoverPending` (at start-up) stop the pending share with the owner
 *    token, and delete the row only once the server confirms. Nothing is
 *    ever published either way; an unreachable server leaves the row (and
 *    its owner secret) pending for the next try.
 *
 * **Errors** carry a `ShareErrorCode`, never a token or a body. An answer
 * that isn't JSON (a captive portal's login page) or a TLS failure is
 * `captive`, which the reducer treats as Offline (§6.1); a network failure
 * is `offline`. `share_unavailable` (the failed-token limit) is
 * `rate_limited`, retried later, never an end.
 *
 * Host-free: `fetch`, storage, the sealer and the clock are injected.
 */
import type {
  ShareErrorCode,
  ShareLink,
  ShareRecord,
  ShareResult,
  ShareServerInfo,
} from "@/lib/platform/share-service";
import { formatLinkFragment, isLinkSecret } from "@/lib/sharing/link";
import { assetLimitsOf } from "@/lib/sharing/share-assets-contract";
import {
  authEditFrom,
  authViewFrom,
  linkSecret,
  makeShareKeys,
  type ShareKeys,
  sameSecret,
  viewFrom,
} from "@/lib/sharing/share-keys";
import { isShareId, shareDocumentName } from "@/lib/sharing/share-name";
import { fromBase64url } from "@/lib/sharing/share-web-tokens";

/** How often, and how long, `commit` reads the share's status. */
export const COMMIT_POLL_MS = 500;
export const COMMIT_POLLS = 20;
/** One share request, then it counts as offline. */
export const SHARE_REQUEST_TIMEOUT_MS = 15_000;

export type RemoteRole = "edit" | "view";
export type RemoteStatus =
  | "pending"
  | "live"
  | "paused"
  | "view_only"
  | "ended"
  | "removed";

/** A document's share as storage keeps it, without its secrets. */
export type RemoteRow = {
  docId: string;
  server: string;
  shareId: string;
  role: RemoteRole;
  /** This device holds the owner secret (it shared the document). */
  owner: boolean;
  status: RemoteStatus;
  statusReason: string | null;
};

/** A share's secrets as storage holds them (sealed on desktop). */
export type StoredSecrets = {
  edit: Uint8Array | null;
  view: Uint8Array | null;
  owner: Uint8Array | null;
};

export type PutRemote = {
  docId: string;
  server: string;
  shareId: string;
  role: RemoteRole;
  status: RemoteStatus;
  statusReason: string | null;
  secrets: StoredSecrets;
};

/**
 * Where a host keeps shares (`remotes`) and makes joined documents. Each
 * write names its share id where it can, so a late answer for an earlier
 * share never changes a newer one's row.
 */
export interface ShareLibrary {
  getRemote(docId: string): Promise<RemoteRow | null>;
  remoteSecrets(docId: string): Promise<StoredSecrets | null>;
  /** Replaces the document's row; refuses a share id another document holds. */
  putRemote(input: PutRemote): Promise<void>;
  /** Throws when the row is gone, or (with `shareId`) belongs to another share. */
  setRemoteStatus(input: {
    docId: string;
    status: RemoteStatus;
    statusReason: string | null;
    shareId?: string;
  }): Promise<void>;
  /** Deletes the row (only that share's, with `shareId`) and its secrets. */
  deleteRemote(input: { docId: string; shareId?: string }): Promise<void>;
  listRemotes(): Promise<RemoteRow[]>;
  findRemote(input: {
    server: string;
    shareId: string;
  }): Promise<{ docId: string; trashed: boolean } | null>;
  /** The document's lineage, which `POST /api/shares` declares. */
  lineage(docId: string): Promise<string>;
  /** A new, empty document for a join. */
  createDoc(): Promise<string>;
  /** Removes a join's document that could not be recorded. */
  discardDoc(id: string): Promise<void>;
}

/**
 * Seals a secret before storage sees it, and opens it again (desktop:
 * `safeStorage`; the web: as is). Sealing may throw (no keychain), before
 * the server is ever asked.
 */
export type SecretSealer = {
  seal(secret: Uint8Array): Uint8Array;
  open(sealed: Uint8Array): Uint8Array;
};

/** Stores secrets as they are (the web library, §8.2). */
export const PLAIN_SEALER: SecretSealer = {
  seal: (secret) => secret,
  open: (sealed) => sealed,
};

/** Event names and codes only: never an id or a token. */
export type ShareLog = (
  event: string,
  fields?: Record<string, number | boolean | string>,
) => void;

export type ShareClientDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  library: ShareLibrary;
  sealer: SecretSealer;
  /**
   * The sync server's origin, `wss://…`: the host's own, never one a link,
   * a document or a server answer names. Desktop passes the build's; the web
   * library passes the build's in production (`library-sharing.ts`), and its
   * CSP's `connect-src` is what pins the page to it.
   */
  server: string;
  /** The web host links point at (`tiny.docs.plus`), over https. */
  linkHost: string;
  /**
   * The links' origin instead, when it isn't `https://<linkHost>`: the web
   * library's sandbox origin, which is plain http on a local server.
   */
  linkOrigin?: string;
  /** The client schema `POST /api/shares` declares (`CLIENT_SCHEMA`). */
  schema: number;
  makeKeys?: () => ShareKeys | Promise<ShareKeys>;
  sleep?: (ms: number) => Promise<void>;
  commitPolls?: number;
  log?: ShareLog;
};

/** What the holder needs to connect (P4.4b): never the owner secret. */
export type ShareConnection = {
  server: string;
  /** `share:<share_id>`, the server's document name. */
  documentName: string;
  role: "edit" | "view";
  /** `auth_edit` or `auth_view`, base64url. */
  token: string;
};

/** A share link's parts, as `parseLinkFragment` and the path gave them. */
export type JoinLink = {
  shareId: string;
  role: "edit" | "view";
  secret: string;
};

const fail = <T>(code: ShareErrorCode): ShareResult<T> => ({ ok: false, code });
const ok = <T>(value: T): ShareResult<T> => ({ ok: true, value });

/** The server's error codes, mapped to the port's. */
function codeOf(status: number, error: unknown): ShareErrorCode {
  if (status === 429 || error === "share_unavailable") return "rate_limited";
  if (status === 410)
    return error === "sharing_stopped" ? "sharing_stopped" : "not_found";
  if (status === 404) return "not_found";
  if (status === 403 || status === 401) return "forbidden";
  if (error === "shares_readonly" || error === "shares_full")
    return "rate_limited";
  return "server_error";
}

/** Codes after which the server may still have done what was asked. */
const RETRYABLE: ReadonlySet<ShareErrorCode> = new Set([
  "offline",
  "captive",
  "rate_limited",
  "server_error",
]);

/** The Hocus HTTP origin of a sync server's `ws(s)://` origin. */
export function httpOrigin(server: string): string {
  return server.replace(/^ws(s?):/, "http$1:");
}

export function createShareClient(deps: ShareClientDeps) {
  const http = httpOrigin(deps.server);
  const makeKeys = deps.makeKeys ?? (() => makeShareKeys());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const { library, sealer } = deps;

  /** One JSON request; never throws, never logs a token or a body. */
  async function request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options: { token?: string; body?: unknown } = {},
  ): Promise<ShareResult<Record<string, unknown>>> {
    const headers: Record<string, string> = {};
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.body !== undefined)
      headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await deps.fetch(`${http}${path}`, {
        method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        // Never a referrer: the page's address is nobody's business.
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(SHARE_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // A certificate error is a portal intercepting TLS, not a refusal.
      const text = String((error as { message?: unknown })?.message ?? "");
      return fail(/CERT|SSL|TLS/i.test(text) ? "captive" : "offline");
    }
    // `HOCUS_SHARES=off` answers the share paths with a plain 404.
    if (response.status === 404) return fail("not_found");
    const type = response.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/json"))
      return fail("captive");
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return fail("captive");
    }
    const record =
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    if (!response.ok) return fail(codeOf(response.status, record.error));
    return ok(record);
  }

  /** Whether the server had sharing on when it last answered, if it has. */
  let lastShares: boolean | null = null;

  async function info(): Promise<ShareResult<ShareServerInfo>> {
    const answer = await request("GET", "/api/info");
    if (!answer.ok) {
      if (answer.code !== "not_found") return answer;
      lastShares = false;
      return fail("shares_off");
    }
    const value = answer.value;
    const features = value.features as { shares?: unknown } | undefined;
    if (
      typeof value.maxDocBytes !== "number" ||
      typeof value.minClientSchema !== "number"
    )
      return fail("server_error");
    lastShares = features?.shares === "on";
    return ok({
      shares: lastShares,
      maxDocBytes: value.maxDocBytes,
      minClientSchema: value.minClientSchema,
      assets: assetLimitsOf(value),
    });
  }

  /**
   * The server's sharing switch as it last answered a Share (`begin`), or
   * null before it has: read with no request, so opening a document never
   * reaches the network (plan Goal 1). Each Share asks again.
   */
  function knownShares(): boolean | null {
    return lastShares;
  }

  /** `docId`'s share with its secrets opened, or null without one. */
  async function storedKeys(docId: string) {
    const row = await library.getRemote(docId);
    if (!row) return null;
    const sealed = await library.remoteSecrets(docId);
    if (!sealed) return null;
    const open = (bytes: Uint8Array | null) =>
      bytes ? sealer.open(bytes) : null;
    return {
      row,
      e: open(sealed.edit),
      view: open(sealed.view),
      owner: open(sealed.owner),
    };
  }

  /**
   * One owner change at a time per document (begin, reset, stop,
   * view-only): two windows, a double click, or a stop racing a reset.
   */
  const busy = new Set<string>();

  async function locked<T>(
    key: string,
    run: () => Promise<ShareResult<T>>,
  ): Promise<ShareResult<T>> {
    if (busy.has(key)) return fail("forbidden");
    busy.add(key);
    try {
      return await run();
    } finally {
      busy.delete(key);
    }
  }

  /**
   * Records a minted share as pending with its sealed secrets; if that
   * fails, takes the share back while the owner secret is still here.
   */
  async function recordPending(
    docId: string,
    shareId: string,
    keys: ShareKeys,
    sealed: { edit: Uint8Array; owner: Uint8Array },
  ): Promise<ShareResult<null>> {
    try {
      await library.putRemote({
        docId,
        server: deps.server,
        shareId,
        role: "edit",
        status: "pending",
        statusReason: null,
        secrets: { edit: sealed.edit, view: null, owner: sealed.owner },
      });
      return ok(null);
    } catch {
      await request("DELETE", `/api/shares/${shareId}`, {
        token: keys.ownerToken,
      });
      return fail("server_error");
    }
  }

  /** The new pending share's upload connection. */
  const uploadConnection = (
    shareId: string,
    keys: ShareKeys,
  ): ShareConnection => ({
    server: deps.server,
    documentName: shareDocumentName(shareId),
    role: "edit",
    token: keys.authEdit,
  });

  /**
   * Step 1: a pending share for `docId`. The caller has checked the
   * holder and the person confirmed. Refused while the document already
   * has a share or a begin is running. Secrets are sealed before the
   * server is asked, and the pending row written before anything uploads,
   * so a crash never loses the owner secret (`recoverPending`).
   */
  function begin(docId: string): Promise<ShareResult<ShareConnection>> {
    return locked(docId, async () => {
      if (await library.getRemote(docId)) return fail("forbidden");
      const server = await info();
      if (!server.ok) return server;
      if (!server.value.shares) return fail("shares_off");
      if (server.value.minClientSchema > deps.schema)
        return fail("client_outdated");
      const keys = await makeKeys();
      const sealed = {
        edit: sealer.seal(keys.e),
        owner: sealer.seal(keys.owner),
      };
      const lineage = await library.lineage(docId);
      const created = await request("POST", "/api/shares", {
        body: { lineage, ...keys.hashes, schema: deps.schema },
      });
      if (!created.ok) return created;
      const shareId = created.value.share_id;
      if (typeof shareId !== "string" || !isShareId(shareId))
        return fail("server_error");
      const recorded = await recordPending(docId, shareId, keys, sealed);
      if (!recorded.ok) return recorded;
      log("share_begun");
      return ok(uploadConnection(shareId, keys));
    });
  }

  /**
   * Step 3: waits for the server to report committed, then goes live.
   * Retryable failures (offline, a portal, busy, a server error) keep
   * polling and, if they last, answer with the row still pending: the
   * server may already have committed it, and only the owner secret in
   * that row can stop it. Only an answer that the share is gone deletes it.
   */
  async function commit(docId: string): Promise<ShareResult<ShareRecord>> {
    const stored = await storedKeys(docId);
    if (stored?.row.status !== "pending" || !stored.owner)
      return fail("not_found");
    const ownerToken = linkSecret(stored.owner);
    const shareId = stored.row.shareId;
    const polls = deps.commitPolls ?? COMMIT_POLLS;
    let last: ShareErrorCode = "offline";
    for (let poll = 0; poll < polls; poll++) {
      const status = await request("GET", `/api/shares/${shareId}/status`, {
        token: ownerToken,
      });
      // Only "gone" ends it here; a refusal (`forbidden`: the failed-token
      // limit, a clock skew) keeps the row and its owner secret.
      if (
        !status.ok &&
        (status.code === "not_found" || status.code === "sharing_stopped")
      ) {
        await library.deleteRemote({ docId, shareId });
        return status;
      }
      if (!status.ok) {
        last = status.code;
        if (!RETRYABLE.has(status.code)) return status;
      }
      if (status.ok && status.value.status === "ended") {
        await library.deleteRemote({ docId, shareId });
        return fail("sharing_stopped");
      }
      if (status.ok && status.value.status === "committed") {
        try {
          await library.setRemoteStatus({
            docId,
            status: "live",
            statusReason: null,
            shareId,
          });
        } catch {
          // The row moved on (a reset, a stop): not this share's to finish.
          return fail("not_found");
        }
        log("share_committed");
        return ok({
          docId,
          server: stored.row.server,
          shareId,
          role: "edit",
          owner: true,
        });
      }
      await sleep(COMMIT_POLL_MS);
    }
    return fail(last);
  }

  /**
   * Step 4 (Cancel, a failed upload, a closed window) and start-up
   * recovery: stops the pending share on the server, then forgets it, but
   * only once the server confirms it is gone (stopped, ended or unknown).
   * On any other failure the pending row stays for the next attempt, with
   * the owner secret. Never touches a committed share.
   */
  async function cancel(docId: string): Promise<boolean> {
    const stored = await storedKeys(docId);
    if (stored?.row.status !== "pending") return false;
    if (stored.owner) {
      const stopped = await request(
        "DELETE",
        `/api/shares/${stored.row.shareId}`,
        { token: linkSecret(stored.owner) },
      );
      if (
        !stopped.ok &&
        stopped.code !== "not_found" &&
        stopped.code !== "sharing_stopped"
      )
        return false;
    }
    await library.deleteRemote({ docId, shareId: stored.row.shareId });
    log("share_cancelled");
    return true;
  }

  /**
   * At start-up: every pending share is stopped and forgotten. A share the
   * app quit or crashed during is never published (plan §5.4), even if the
   * server committed it meanwhile. Returns how many were cleared; one the
   * server can't be reached for stays pending until the next start.
   */
  async function recoverPending(): Promise<number> {
    const rows = (await library.listRemotes()).filter(
      (row) => row.status === "pending",
    );
    let cleared = 0;
    for (const row of rows) if (await cancel(row.docId)) cleared += 1;
    return cleared;
  }

  /** What the holder connects with: a pending share's upload, or a live one. */
  async function connection(
    docId: string,
  ): Promise<ShareResult<ShareConnection>> {
    const stored = await storedKeys(docId);
    if (!stored) return fail("not_found");
    const { row } = stored;
    const documentName = shareDocumentName(row.shareId);
    // Made view-only: the edit hash is off, so even the owner reads with
    // the view token (an edit token would be refused, and redialled).
    if (row.role === "edit" && stored.e && row.status === "view_only")
      return ok({
        server: row.server,
        documentName,
        role: "view",
        token: await authViewFrom(await viewFrom(stored.e)),
      });
    if (row.role === "edit" && stored.e)
      return ok({
        server: row.server,
        documentName,
        role: "edit",
        token: await authEditFrom(stored.e),
      });
    // A view joiner holds only `view`: `auth_view = HKDF(view, …)`.
    if (stored.view)
      return ok({
        server: row.server,
        documentName,
        role: "view",
        token: await authViewFrom(stored.view),
      });
    return fail("not_found");
  }

  /**
   * The links to copy, only once the share is live (never while pending):
   * the edit link and the view link derived from it, or the view link
   * alone for a viewer or a share made view-only.
   */
  async function links(docId: string): Promise<ShareResult<ShareLink[]>> {
    const stored = await storedKeys(docId);
    // Only a share that still works: never pending, ended or removed.
    if (
      !stored ||
      !(["live", "paused", "view_only"] as string[]).includes(stored.row.status)
    )
      return fail("not_found");
    const origin = deps.linkOrigin ?? `https://${deps.linkHost}`;
    const base = `${origin}/s/${stored.row.shareId}#`;
    const view = stored.view ?? (stored.e ? await viewFrom(stored.e) : null);
    const result: ShareLink[] = [];
    if (
      stored.row.role === "edit" &&
      stored.row.status !== "view_only" &&
      stored.e
    )
      result.push({
        role: "edit",
        url: base + formatLinkFragment("edit", linkSecret(stored.e)),
      });
    if (view)
      result.push({
        role: "view",
        url: base + formatLinkFragment("view", linkSecret(view)),
      });
    return result.length > 0 ? ok(result) : fail("not_found");
  }

  /** The stored share with its owner secret, unless it is still pending. */
  async function owned(docId: string) {
    const stored = await storedKeys(docId);
    return stored?.owner && stored.row.status !== "pending" ? stored : null;
  }

  /**
   * Reset link: new secrets and a new share id; both links change. Owner
   * only, never while pending. The new secrets are sealed before the
   * server is asked; the new share is recorded pending (the server holds
   * it pending too) and goes live through the upload and `commit`, like a
   * first share. If it can't be recorded, it is deleted at once.
   */
  function resetLink(docId: string): Promise<ShareResult<ShareConnection>> {
    return locked(docId, async () => {
      const stored = await owned(docId);
      if (!stored?.owner) return fail("forbidden");
      const keys = await makeKeys();
      const sealed = {
        edit: sealer.seal(keys.e),
        owner: sealer.seal(keys.owner),
      };
      const reset = await request(
        "POST",
        `/api/shares/${stored.row.shareId}/reset`,
        {
          token: linkSecret(stored.owner),
          body: { ...keys.hashes, schema: deps.schema },
        },
      );
      if (!reset.ok) {
        if (RETRYABLE.has(reset.code)) await settleLostReset(docId, stored);
        return reset;
      }
      const shareId = reset.value.share_id;
      if (typeof shareId !== "string" || !isShareId(shareId))
        return fail("server_error");
      const recorded = await recordPending(docId, shareId, keys, sealed);
      if (!recorded.ok) return recorded;
      log("share_reset");
      return ok(uploadConnection(shareId, keys));
    });
  }

  /**
   * A reset whose answer never came: the server may have ended the old
   * share and made a new one we never learned. If the old one reads ended,
   * the row says so (Ended: link replaced) instead of offering dead links;
   * the new share never commits (nothing uploads to it) and the server's
   * pending TTL removes it.
   */
  async function settleLostReset(
    docId: string,
    stored: { row: { shareId: string }; owner: Uint8Array | null },
  ): Promise<void> {
    if (!stored.owner) return;
    const status = await request(
      "GET",
      `/api/shares/${stored.row.shareId}/status`,
      { token: linkSecret(stored.owner) },
    );
    const ended =
      (status.ok && status.value.status === "ended") ||
      (!status.ok && status.code === "sharing_stopped");
    if (!ended) return;
    await library
      .setRemoteStatus({
        docId,
        status: "ended",
        statusReason: "link_reset",
        shareId: stored.row.shareId,
      })
      .catch(() => undefined);
  }

  /** Turns editing off for everyone; the view link keeps working. Owner only. */
  function makeViewOnly(docId: string): Promise<ShareResult<null>> {
    return locked(docId, async () => {
      const stored = await owned(docId);
      if (!stored?.owner) return fail("forbidden");
      const done = await request(
        "POST",
        `/api/shares/${stored.row.shareId}/view-only`,
        { token: linkSecret(stored.owner), body: {} },
      );
      if (!done.ok) return done;
      await library
        .setRemoteStatus({
          docId,
          status: "view_only",
          statusReason: null,
          shareId: stored.row.shareId,
        })
        .catch(() => undefined);
      return ok(null);
    });
  }

  /**
   * Ends the share for everyone. Refused offline (details spec §8.2:
   * "Connect to stop sharing"). An already-ended share still goes Local.
   */
  function stopSharing(docId: string): Promise<ShareResult<null>> {
    return locked(docId, async () => {
      const stored = await owned(docId);
      if (!stored?.owner) return fail("forbidden");
      const done = await stopWithOwner(
        stored.row.shareId,
        linkSecret(stored.owner),
      );
      if (!done.ok) return done;
      await library.deleteRemote({ docId, shareId: stored.row.shareId });
      log("share_stopped");
      return ok(null);
    });
  }

  /**
   * `DELETE /api/shares/:id` with the stored owner token. A share that
   * already ended, or that the server no longer knows (the retention
   * purge), counts as stopped: only this library's own secret is sent.
   */
  async function stopWithOwner(
    shareId: string,
    ownerToken: string,
  ): Promise<ShareResult<null>> {
    const done = await request("DELETE", `/api/shares/${shareId}`, {
      token: ownerToken,
    });
    if (
      !done.ok &&
      done.code !== "sharing_stopped" &&
      done.code !== "not_found"
    )
      return done;
    return ok(null);
  }

  /**
   * The web's stop-sharing key (Q2 = a): `DELETE` with a token the person
   * pasted, for a share this library may no longer hold (eviction).
   * Unlike {@link stopWithOwner}, `not_found` is a refusal: the server
   * answers a wrong token and an unknown share alike (so only a token's
   * holder learns a share's state), and a wrong key must never read as
   * stopped. `already_ended`: the key is right and the link had ended.
   */
  async function stopWithKey(
    shareId: string,
    ownerToken: string,
  ): Promise<ShareResult<"stopped" | "already_ended">> {
    if (!isShareId(shareId)) return fail("not_found");
    const done = await request("DELETE", `/api/shares/${shareId}`, {
      token: ownerToken,
    });
    if (done.ok) {
      log("share_stopped_with_key");
      return ok("stopped");
    }
    return done.code === "sharing_stopped" ? ok("already_ended") : done;
  }

  /** This device leaves the share; the document is Local again. Never a pending one. */
  async function stopSyncingHere(docId: string): Promise<ShareResult<null>> {
    const row = await library.getRemote(docId);
    if (!row || row.status === "pending") return fail("not_found");
    await library.deleteRemote({ docId });
    return ok(null);
  }

  /**
   * Join (P4.5, W10; plan §5.4 "Joining"): a share this library already
   * has opens that document; otherwise the link's token is checked
   * against the share's status, then a new document records it with the
   * link's own secret only, sealed (an edit link keeps `e`, a view link
   * only `v`). It syncs from the server on first open (`joining`). Never
   * a pending or ended share.
   */
  async function join(
    link: JoinLink,
  ): Promise<ShareResult<{ docId: string; existing: boolean }>> {
    if (!isShareId(link.shareId) || !isLinkSecret(link.role, link.secret))
      return fail("not_found");
    const held = await heldShare(link);
    if (held.kind === "mismatch") return fail("forbidden");
    if (held.kind === "held") return ok({ docId: held.docId, existing: true });
    return locked(`join:${link.shareId}`, async () => {
      const secret = fromBase64url(link.secret);
      const token =
        link.role === "edit"
          ? await authEditFrom(secret)
          : await authViewFrom(secret);
      const status = await request(
        "GET",
        `/api/shares/${link.shareId}/status`,
        { token },
      );
      if (!status.ok) return status;
      if (status.value.status === "ended") return fail("sharing_stopped");
      if (status.value.status !== "committed") return fail("not_found");
      const sealed = sealer.seal(secret);
      const docId = await library.createDoc();
      try {
        await library.putRemote({
          docId,
          server: deps.server,
          shareId: link.shareId,
          role: link.role,
          status:
            link.role === "view" || status.value.view_only === true
              ? "view_only"
              : "live",
          statusReason: null,
          secrets:
            link.role === "edit"
              ? { edit: sealed, view: null, owner: null }
              : { edit: null, view: sealed, owner: null },
        });
      } catch {
        // Not recorded: the empty document goes too.
        await library.discardDoc(docId).catch(() => undefined);
        return fail("server_error");
      }
      log("share_joined");
      return ok({ docId, existing: false });
    });
  }

  /**
   * Whether this library already holds the link's share (#333 review). It
   * counts only if the link's secret is the one stored for it: an edit
   * link matches the stored edit secret, or the view secret a view-only
   * join keeps; a view link matches the stored view secret, or the one
   * the edit secret derives. Compared in constant time.
   */
  async function heldShare(
    link: JoinLink,
  ): Promise<
    | { kind: "none" }
    | { kind: "mismatch" }
    | { kind: "held"; docId: string; trashed: boolean }
  > {
    if (!isShareId(link.shareId) || !isLinkSecret(link.role, link.secret))
      return { kind: "none" };
    const found = await library.findRemote({
      server: deps.server,
      shareId: link.shareId,
    });
    if (!found) return { kind: "none" };
    let stored: Awaited<ReturnType<typeof storedKeys>>;
    try {
      stored = await storedKeys(found.docId);
    } catch {
      // Sealed secrets that can't be opened here prove nothing.
      return { kind: "mismatch" };
    }
    const given = fromBase64url(link.secret);
    const e = stored?.e ?? null;
    const view = stored?.view ?? (e ? await viewFrom(e) : null);
    // An edit link: the stored edit secret, or (a view-only join keeps no
    // edit secret) the view secret it derives.
    const matches =
      link.role === "edit"
        ? e
          ? sameSecret(e, given)
          : sameSecret(view, await viewFrom(given))
        : sameSecret(view, given);
    return matches
      ? { kind: "held", docId: found.docId, trashed: found.trashed }
      : { kind: "mismatch" };
  }

  return {
    heldShare,
    info,
    knownShares,
    begin,
    join,
    commit,
    cancel,
    recoverPending,
    connection,
    links,
    resetLink,
    makeViewOnly,
    stopSharing,
    stopWithKey,
    stopSyncingHere,
  };
}

export type ShareClient = ReturnType<typeof createShareClient>;
