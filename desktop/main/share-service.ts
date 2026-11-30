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
 *    `recoverPending` (start and quit) stop the pending share with the
 *    owner token and delete the row. Nothing is ever published either way.
 *
 * **Errors** carry a `ShareErrorCode`, never a token or a body. An answer
 * that isn't JSON (a captive portal's login page) or a TLS failure is
 * `captive`, which the reducer treats as Offline (§6.1); a network failure
 * is `offline`. `share_unavailable` (the failed-token limit) is
 * `rate_limited`, retried later, never an end.
 *
 * Electron-free: `fetch`, storage, the sealer and the clock are injected.
 */
import type {
  ShareErrorCode,
  ShareLink,
  ShareRecord,
  ShareResult,
  ShareServerInfo,
} from "@/lib/platform/share-service";
import { formatLinkFragment } from "@/lib/sharing/link";
import { shareDocumentName } from "@/lib/sharing/share-name";

import type { SafeFields } from "./diagnostics";
import type { StorageCall } from "./doc-handlers";
import type { Sealer } from "./secret-sealer";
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
        signal: AbortSignal.timeout(SHARE_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // A certificate error is a portal intercepting TLS, not a refusal.
      const text = String((error as { message?: unknown })?.message ?? "");
      return fail(/CERT|SSL|TLS/i.test(text) ? "captive" : "offline");
    }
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

  async function info(): Promise<ShareResult<ShareServerInfo>> {
    const answer = await request("GET", "/api/info");
    if (!answer.ok)
      return answer.code === "not_found" ? fail("shares_off") : answer;
    const value = answer.value;
    const features = value.features as { shares?: unknown } | undefined;
    if (
      typeof value.maxDocBytes !== "number" ||
      typeof value.minClientSchema !== "number"
    )
      return fail("server_error");
    return ok({
      shares: features?.shares === "on",
      maxDocBytes: value.maxDocBytes,
      minClientSchema: value.minClientSchema,
    });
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

  return {
    info,

    /**
     * Step 1: a pending share for `docId`. The caller (IPC) has checked the
     * window holds the document and the person confirmed in the consent
     * window. Refused while the document already has a share. The pending
     * row, with the sealed secrets, is written before anything uploads, so
     * a crash never loses the owner secret (`recoverPending`).
     */
    async begin(docId: string): Promise<ShareResult<ShareConnection>> {
      if (await remoteOf(docId)) return fail("forbidden");
      const server = await info();
      if (!server.ok) return server;
      if (!server.value.shares) return fail("shares_off");
      if (server.value.minClientSchema > deps.schema)
        return fail("client_outdated");
      const keys = makeKeys();
      // Sealed first: no share is created that couldn't be recorded.
      const secrets = {
        edit: deps.sealer.seal(keys.e),
        view: null,
        owner: deps.sealer.seal(keys.owner),
      };
      const { lineage } = await deps.call("docIdentity", { docId });
      const created = await request("POST", "/api/shares", {
        body: { lineage, ...keys.hashes, schema: deps.schema },
      });
      if (!created.ok) return created;
      const shareId = created.value.share_id;
      if (typeof shareId !== "string") return fail("server_error");
      try {
        await deps.call("putRemote", {
          docId,
          server: deps.server,
          shareId,
          role: "edit",
          status: "pending",
          statusReason: null,
          secrets,
        });
      } catch {
        // Not recorded: take the share back now, while the secret is here.
        await request("DELETE", `/api/shares/${shareId}`, {
          token: keys.ownerToken,
        });
        return fail("server_error");
      }
      log("share_begun");
      return ok({
        server: deps.server,
        documentName: shareDocumentName(shareId),
        role: "edit",
        token: keys.authEdit,
      });
    },

    /** Step 3: waits for the server to report committed, then goes live. */
    async commit(docId: string): Promise<ShareResult<ShareRecord>> {
      const stored = await storedKeys(docId);
      if (stored?.row.status !== "pending" || !stored.owner)
        return fail("not_found");
      const ownerToken = linkSecret(stored.owner);
      const polls = deps.commitPolls ?? COMMIT_POLLS;
      for (let poll = 0; poll < polls; poll++) {
        const status = await request(
          "GET",
          `/api/shares/${stored.row.shareId}/status`,
          { token: ownerToken },
        );
        if (!status.ok && status.code !== "rate_limited") {
          await this.cancel(docId);
          return status;
        }
        if (status.ok && status.value.status === "ended") {
          await deps.call("deleteRemote", { docId });
          return fail("sharing_stopped");
        }
        if (status.ok && status.value.status === "committed") {
          await deps.call("setRemoteStatus", {
            docId,
            status: "live",
            statusReason: null,
          });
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
      return fail("offline");
    },

    /**
     * Step 4 (Cancel, a failed upload, a closed window): stops the pending
     * share on the server, then forgets it. Never touches a committed one.
     */
    async cancel(docId: string): Promise<void> {
      const stored = await storedKeys(docId);
      if (stored?.row.status !== "pending") return;
      if (stored.owner)
        await request("DELETE", `/api/shares/${stored.row.shareId}`, {
          token: linkSecret(stored.owner),
        });
      await deps.call("deleteRemote", { docId });
      log("share_cancelled");
    },

    /**
     * At start, and before quit: every pending share is stopped and
     * forgotten. A share the app quit or crashed during is never published
     * (plan §5.4), even if the server committed it meanwhile.
     */
    async recoverPending(): Promise<number> {
      const rows = (await deps.call("listRemotes", {})).filter(
        (row) => row.status === "pending",
      );
      for (const row of rows) await this.cancel(row.docId);
      return rows.length;
    },

    /** What the holder window connects with (P4.4b). */
    async connection(docId: string): Promise<ShareResult<ShareConnection>> {
      const stored = await storedKeys(docId);
      if (!stored) return fail("not_found");
      const { row } = stored;
      const documentName = shareDocumentName(row.shareId);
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
    },

    /** The edit link and the view link derived from it; view only for a viewer. */
    async links(docId: string): Promise<ShareResult<ShareLink[]>> {
      const stored = await storedKeys(docId);
      if (!stored) return fail("not_found");
      const base = `https://${deps.linkHost}/s/${stored.row.shareId}#`;
      const view = stored.view ?? (stored.e ? viewFrom(stored.e) : null);
      const links: ShareLink[] = [];
      if (stored.row.role === "edit" && stored.e)
        links.push({
          role: "edit",
          url: base + formatLinkFragment("edit", linkSecret(stored.e)),
        });
      if (view)
        links.push({
          role: "view",
          url: base + formatLinkFragment("view", linkSecret(view)),
        });
      return links.length > 0 ? ok(links) : fail("not_found");
    },

    /** Reset link: new secrets and a new share id; both links change. Owner only. */
    async resetLink(docId: string): Promise<ShareResult<ShareRecord>> {
      const stored = await storedKeys(docId);
      if (!stored?.owner) return fail("forbidden");
      const keys = makeKeys();
      const reset = await request(
        "POST",
        `/api/shares/${stored.row.shareId}/reset`,
        {
          token: linkSecret(stored.owner),
          body: { ...keys.hashes, schema: deps.schema },
        },
      );
      if (!reset.ok) return reset;
      const shareId = reset.value.share_id;
      if (typeof shareId !== "string") return fail("server_error");
      await deps.call("putRemote", {
        docId,
        server: stored.row.server,
        shareId,
        role: "edit",
        status: "live",
        statusReason: null,
        secrets: {
          edit: deps.sealer.seal(keys.e),
          view: null,
          owner: deps.sealer.seal(keys.owner),
        },
      });
      log("share_reset");
      return ok({
        docId,
        server: stored.row.server,
        shareId,
        role: "edit",
        owner: true,
      });
    },

    /** Turns editing off for everyone; the view link keeps working. Owner only. */
    async makeViewOnly(docId: string): Promise<ShareResult<null>> {
      const stored = await storedKeys(docId);
      if (!stored?.owner) return fail("forbidden");
      const done = await request(
        "POST",
        `/api/shares/${stored.row.shareId}/view-only`,
        { token: linkSecret(stored.owner), body: {} },
      );
      if (!done.ok) return done;
      await deps.call("setRemoteStatus", {
        docId,
        status: "view_only",
        statusReason: null,
      });
      return ok(null);
    },

    /**
     * Ends the share for everyone. Refused offline (details spec §8.2:
     * "Connect to stop sharing"). An already-ended share still goes Local.
     */
    async stopSharing(docId: string): Promise<ShareResult<null>> {
      const stored = await storedKeys(docId);
      if (!stored?.owner) return fail("forbidden");
      const done = await request(
        "DELETE",
        `/api/shares/${stored.row.shareId}`,
        {
          token: linkSecret(stored.owner),
        },
      );
      if (
        !done.ok &&
        done.code !== "sharing_stopped" &&
        done.code !== "not_found"
      )
        return done;
      await deps.call("deleteRemote", { docId });
      log("share_stopped");
      return ok(null);
    },

    /** This device leaves the share; the document is Local again. */
    async stopSyncingHere(docId: string): Promise<ShareResult<null>> {
      if (!(await remoteOf(docId))) return fail("not_found");
      await deps.call("deleteRemote", { docId });
      return ok(null);
    },
  };
}

export type ShareServiceMain = ReturnType<typeof createShareService>;
