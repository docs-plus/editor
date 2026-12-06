/**
 * Main's `ShareService` (plan §5.4, P4.4; details spec §8.2;
 * `lib/platform/share-service.ts`). Owner calls run here, through
 * `net.fetch` (plan Appendix A, P4.4), so the owner secret never reaches a
 * renderer and no renderer chooses the server.
 *
 * **Going live** (the link appears only once the share is committed):
 * 1. `begin`: fresh `e` and owner secrets (`share-crypto.ts`), then
 *    `POST /api/shares` with the three hashes and the document's lineage.
 *    The server mints `share_id` and holds a **pending** share. Main
 *    records it at once as a `pending` remotes row, secrets sealed, then
 *    hands the holder window the edit token and the server's document
 *    name for its upload (P4.4b).
 * 2. The window uploads the images, then the document, over its provider.
 *    The server's first store commits the share.
 * 3. `commit`: main polls `…/status` with the owner token until it reads
 *    `committed`, and only then turns the row `live`: the link exists from
 *    here on.
 * 4. `cancel` (Cancel, a failed upload, the window closing) and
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
 * Electron-free: `fetch`, storage, the sealer and the clock are injected.
 */
import { timingSafeEqual } from "node:crypto";

import type {
  ShareErrorCode,
  ShareLink,
  ShareRecord,
  ShareResult,
  ShareServerInfo,
} from "@/lib/platform/share-service";
import { formatLinkFragment, isLinkSecret } from "@/lib/sharing/link";
import { isShareId, shareDocumentName } from "@/lib/sharing/share-name";

import type { SafeFields } from "./diagnostics";
import type { StorageCall } from "./doc-handlers";
import type { Sealer } from "./secret-sealer";
import { assetLimitsOf } from "./share-assets";
import {
  authEditFrom,
  authViewFrom,
  linkSecret,
  makeShareKeys,
  type ShareKeys,
  viewFrom,
} from "./share-crypto";

/** How often, and how long, `commit` reads the share's status. */
export const COMMIT_POLL_MS = 500;
export const COMMIT_POLLS = 20;
/** One share request, then it counts as offline. */
export const SHARE_REQUEST_TIMEOUT_MS = 15_000;

export type ShareServiceDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  call: StorageCall;
  sealer: Sealer;
  /** The sync server's origin, `wss://…` (the build's, never a renderer's). */
  server: string;
  /** The web host links point at (`tiny.docs.plus`). */
  linkHost: string;
  /** The client schema `POST /api/shares` declares (`CLIENT_SCHEMA`). */
  schema: number;
  makeKeys?: () => ShareKeys;
  sleep?: (ms: number) => Promise<void>;
  commitPolls?: number;
  log?: (event: string, fields?: SafeFields) => void;
};

/** What the holder window needs to connect (P4.4b): never the owner secret. */
export type ShareConnection = {
  server: string;
  /** `share:<share_id>`, the server's document name. */
  documentName: string;
  role: "edit" | "view";
  /** `auth_edit` or `auth_view`, base64url. */
  token: string;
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

export function createShareService(deps: ShareServiceDeps) {
  const http = deps.server.replace(/^ws(s?):/, "http$1:");
  const makeKeys = deps.makeKeys ?? (() => makeShareKeys());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});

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
    const row = await remoteOf(docId);
    if (!row) return null;
    const sealed = await deps.call("remoteSecrets", { docId });
    if (!sealed) return null;
    const open = (bytes: Uint8Array | null) =>
      bytes ? deps.sealer.open(bytes) : null;
    return {
      row,
      e: open(sealed.edit),
      view: open(sealed.view),
      owner: open(sealed.owner),
    };
  }

  const remoteOf = (docId: string) => deps.call("getRemote", { docId });

  /**
   * One owner change at a time per document (begin, reset, stop,
   * view-only): two windows, a double click, or a stop racing a reset.
   * Every storage write also names its share id, so a late answer for an
   * earlier share can never change a newer one's row.
   */
  const busy = new Set<string>();

  async function locked<T>(
    docId: string,
    run: () => Promise<ShareResult<T>>,
  ): Promise<ShareResult<T>> {
    if (busy.has(docId)) return fail("forbidden");
    busy.add(docId);
    try {
      return await run();
    } finally {
      busy.delete(docId);
    }
  }

  /** Codes after which the server may still have done what was asked. */
  const RETRYABLE: ReadonlySet<ShareErrorCode> = new Set([
    "offline",
    "captive",
    "rate_limited",
    "server_error",
  ]);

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
      await deps.call("putRemote", {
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

  /**
   * Step 1: a pending share for `docId`. The caller (IPC) has checked the
   * window holds the document and the person confirmed in the consent
   * window. Refused while the document already has a share or a begin is
   * running. Secrets are sealed before the server is asked, and the
   * pending row written before anything uploads, so a crash never loses
   * the owner secret (`recoverPending`).
   */
  async function begin(docId: string): Promise<ShareResult<ShareConnection>> {
    if (busy.has(docId)) return fail("forbidden");
    busy.add(docId);
    try {
      if (await remoteOf(docId)) return fail("forbidden");
      const server = await info();
      if (!server.ok) return server;
      if (!server.value.shares) return fail("shares_off");
      if (server.value.minClientSchema > deps.schema)
        return fail("client_outdated");
      const keys = makeKeys();
      const sealed = {
        edit: deps.sealer.seal(keys.e),
        owner: deps.sealer.seal(keys.owner),
      };
      const { lineage } = await deps.call("docIdentity", { docId });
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
      return ok({
        server: deps.server,
        documentName: shareDocumentName(shareId),
        role: "edit",
        token: keys.authEdit,
      });
    } finally {
      busy.delete(docId);
    }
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
    const polls = deps.commitPolls ?? COMMIT_POLLS;
    let last: ShareErrorCode = "offline";
    for (let poll = 0; poll < polls; poll++) {
      const status = await request(
        "GET",
        `/api/shares/${stored.row.shareId}/status`,
        { token: ownerToken },
      );
      // Only "gone" ends it here; a refusal (`forbidden`: the failed-token
      // limit, a clock skew) keeps the row and its owner secret.
      if (
        !status.ok &&
        (status.code === "not_found" || status.code === "sharing_stopped")
      ) {
        // Not found or refused: the share is gone, nothing to keep.
        await deps.call("deleteRemote", { docId, shareId: stored.row.shareId });
        return status;
      }
      if (!status.ok) {
        last = status.code;
        if (!RETRYABLE.has(status.code)) return status;
      }
      if (status.ok && status.value.status === "ended") {
        await deps.call("deleteRemote", { docId, shareId: stored.row.shareId });
        return fail("sharing_stopped");
      }
      if (status.ok && status.value.status === "committed") {
        try {
          await deps.call("setRemoteStatus", {
            docId,
            status: "live",
            statusReason: null,
            shareId: stored.row.shareId,
          });
        } catch {
          // The row moved on (a reset, a stop): not this share's to finish.
          return fail("not_found");
        }
        log("share_committed");
        return ok({
          docId,
          server: stored.row.server,
          shareId: stored.row.shareId,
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
    await deps.call("deleteRemote", { docId, shareId: stored.row.shareId });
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
    const rows = (await deps.call("listRemotes", {})).filter(
      (row) => row.status === "pending",
    );
    let cleared = 0;
    for (const row of rows) if (await cancel(row.docId)) cleared += 1;
    return cleared;
  }

  /** What the holder window connects with: a pending share's upload, or a live one. */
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
        token: authViewFrom(viewFrom(stored.e)),
      });
    if (row.role === "edit" && stored.e)
      return ok({
        server: row.server,
        documentName,
        role: "edit",
        token: authEditFrom(stored.e),
      });
    // A view joiner holds only `view`: `auth_view = HKDF(view, …)`.
    if (stored.view)
      return ok({
        server: row.server,
        documentName,
        role: "view",
        token: authViewFrom(stored.view),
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
    const base = `https://${deps.linkHost}/s/${stored.row.shareId}#`;
    const view = stored.view ?? (stored.e ? viewFrom(stored.e) : null);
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
  async function resetLink(
    docId: string,
  ): Promise<ShareResult<ShareConnection>> {
    if (busy.has(docId)) return fail("forbidden");
    busy.add(docId);
    try {
      const stored = await owned(docId);
      if (!stored?.owner) return fail("forbidden");
      const keys = makeKeys();
      const sealed = {
        edit: deps.sealer.seal(keys.e),
        owner: deps.sealer.seal(keys.owner),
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
      return ok({
        server: deps.server,
        documentName: shareDocumentName(shareId),
        role: "edit",
        token: keys.authEdit,
      });
    } finally {
      busy.delete(docId);
    }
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
    await deps
      .call("setRemoteStatus", {
        docId,
        status: "ended",
        statusReason: "link_reset",
        shareId: stored.row.shareId,
      })
      .catch(() => undefined);
  }

  /** Turns editing off for everyone; the view link keeps working. Owner only. */
  async function makeViewOnly(docId: string): Promise<ShareResult<null>> {
    return locked(docId, () => makeViewOnlyNow(docId));
  }

  async function makeViewOnlyNow(docId: string): Promise<ShareResult<null>> {
    const stored = await owned(docId);
    if (!stored?.owner) return fail("forbidden");
    const done = await request(
      "POST",
      `/api/shares/${stored.row.shareId}/view-only`,
      { token: linkSecret(stored.owner), body: {} },
    );
    if (!done.ok) return done;
    await deps
      .call("setRemoteStatus", {
        docId,
        status: "view_only",
        statusReason: null,
        shareId: stored.row.shareId,
      })
      .catch(() => undefined);
    return ok(null);
  }

  /**
   * Ends the share for everyone. Refused offline (details spec §8.2:
   * "Connect to stop sharing"). An already-ended share still goes Local.
   */
  async function stopSharing(docId: string): Promise<ShareResult<null>> {
    return locked(docId, () => stopSharingNow(docId));
  }

  async function stopSharingNow(docId: string): Promise<ShareResult<null>> {
    const stored = await owned(docId);
    if (!stored?.owner) return fail("forbidden");
    const done = await request("DELETE", `/api/shares/${stored.row.shareId}`, {
      token: linkSecret(stored.owner),
    });
    if (
      !done.ok &&
      done.code !== "sharing_stopped" &&
      done.code !== "not_found"
    )
      return done;
    await deps.call("deleteRemote", { docId, shareId: stored.row.shareId });
    log("share_stopped");
    return ok(null);
  }

  /** This device leaves the share; the document is Local again. Never a pending one. */
  async function stopSyncingHere(docId: string): Promise<ShareResult<null>> {
    const row = await remoteOf(docId);
    if (!row || row.status === "pending") return fail("not_found");
    await deps.call("deleteRemote", { docId });
    return ok(null);
  }

  /**
   * Join (P4.5; plan §5.4 "Joining"): a share this library already has
   * opens that document; otherwise the link's token is checked against
   * the share's status, then a new document records it with the link's
   * own secret only, sealed (an edit link keeps `e`, a view link only
   * `v`). It syncs from the server on first open (`joining`). Never a
   * pending or ended share.
   */
  async function join(link: {
    shareId: string;
    role: "edit" | "view";
    secret: string;
  }): Promise<ShareResult<{ docId: string; existing: boolean }>> {
    if (!isShareId(link.shareId) || !isLinkSecret(link.role, link.secret))
      return fail("not_found");
    const held = await heldShare(link);
    if (held.kind === "mismatch") return fail("forbidden");
    if (held.kind === "held") return ok({ docId: held.docId, existing: true });
    const key = `join:${link.shareId}`;
    if (busy.has(key)) return fail("forbidden");
    busy.add(key);
    try {
      const secret = new Uint8Array(Buffer.from(link.secret, "base64url"));
      const token =
        link.role === "edit" ? authEditFrom(secret) : authViewFrom(secret);
      const status = await request(
        "GET",
        `/api/shares/${link.shareId}/status`,
        { token },
      );
      if (!status.ok) return status;
      if (status.value.status === "ended") return fail("sharing_stopped");
      if (status.value.status !== "committed") return fail("not_found");
      const sealed = deps.sealer.seal(secret);
      const created = await deps.call("createDoc", {});
      try {
        await deps.call("putRemote", {
          docId: created.id,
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
        await deps.call("trashDoc", { id: created.id }).catch(() => 0);
        await deps.call("purgeDoc", { id: created.id }).catch(() => 0);
        return fail("server_error");
      }
      log("share_joined");
      return ok({ docId: created.id, existing: false });
    } finally {
      busy.delete(key);
    }
  }

  /**
   * Whether this library already holds the link's share (#333 review). It
   * counts only if the link's secret is the one stored for it: an edit
   * link matches the stored edit secret, or the view secret a view-only
   * join keeps; a view link matches the stored view secret, or the one
   * the edit secret derives. Compared in constant time.
   */
  async function heldShare(link: {
    shareId: string;
    role: "edit" | "view";
    secret: string;
  }): Promise<
    | { kind: "none" }
    | { kind: "mismatch" }
    | { kind: "held"; docId: string; trashed: boolean }
  > {
    if (!isShareId(link.shareId) || !isLinkSecret(link.role, link.secret))
      return { kind: "none" };
    const found = await deps.call("findRemote", {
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
    const given = new Uint8Array(Buffer.from(link.secret, "base64url"));
    const same = (stored: Uint8Array | null, value: Uint8Array) =>
      stored !== null &&
      stored.length === value.length &&
      timingSafeEqual(stored, value);
    const e = stored?.e ?? null;
    const view = stored?.view ?? (e ? viewFrom(e) : null);
    // An edit link: the stored edit secret, or (a view-only join keeps no
    // edit secret) the view secret it derives.
    const ok =
      link.role === "edit"
        ? e
          ? same(e, given)
          : same(view, viewFrom(given))
        : same(view, given);
    return ok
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
    stopSyncingHere,
  };
}

export type ShareServiceMain = ReturnType<typeof createShareService>;
