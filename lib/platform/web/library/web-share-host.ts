/**
 * The web library's share host (W10; web library §8; plan §5.4): the
 * `share.*` calls desktop main answers (`desktop/main/share-handlers.ts`),
 * answered in the page instead, so the shared flow runs unchanged on the
 * web: `useLiveShare` (the driver, Share, Copy link, Manage sharing),
 * `lib/platform/desktop/live-share.ts` (consent, upload, commit) and the
 * sync reducer with its retry contract.
 *
 * - **Secrets** come from the shared share client (`share-client.ts`):
 *   made with `getRandomValues`, derived in the page, and only hashes go
 *   to the server. They stay in `IdbSecretStore`.
 * - **Consent** is a dialog in the page (§8.1), registered by the share
 *   UI ({@link WebShareHost.setConsent}); without one nothing is shared.
 * - **One tab at a time:** only the document's writer tab runs a share
 *   (the UI passes the document only while it writes). The tab uploading
 *   a pending share holds its upload lock (`shareUploadLockName`) until
 *   commit or cancel, and commits or cancels only the share it began.
 *   Edit here anyway never moves that lock, so a new writer can't stop an
 *   upload under way. A pending share whose upload lock is free (its tab
 *   closed) is stopped at start-up ({@link WebShareHost.recoverPending})
 *   or by the writer when it shares (`share.start`).
 * - **Other tabs hear a stop:** Stop a link with a key… in any tab tells
 *   the others ({@link ShareBroadcast}), so the writer goes Local, not
 *   Ended. A tab believes the message only once its own `remotes` row for
 *   that share is gone.
 * - **Images:** the web never uploads (HOCUS_ASSETS is `readonly` in
 *   production, and the web gets no upload path): `share.syncAssets`
 *   uploads nothing, and the consent dialog says the images stay in this
 *   browser. A joiner fetches images the share already has, verifies each
 *   hash (`share-blob-store.ts`) and stores it in the library
 *   (`share.fetchAssets`).
 * - **Backups:** the library's first share makes the backup reminder due
 *   at once (§8.2): the secrets are never in a backup, the content should be.
 * - Nothing here logs; errors carry codes, never a token.
 */
import * as Y from "yjs";

import { type IpcResult, isErrorCode } from "@/desktop/shared/errors";
import type {
  CallArgs,
  CallResult,
  ConsentDetails,
  EventChannel,
  ShareAssetFetchValue,
  ShareStateValue,
} from "@/desktop/shared/ipc-contract";
import type { AssetHex } from "@/lib/assets/asset-ref";
import type { AssetMime } from "@/lib/assets/limits";
import type { BlobStore } from "@/lib/platform/blob-store";
import type { ShareBridge } from "@/lib/platform/share-bridge";
import type { ShareErrorCode } from "@/lib/platform/share-service";
import { createShareBlobStore } from "@/lib/platform/web/share-blob-store";
import { outcomeOf } from "@/lib/platform/web/share-image-retries";
import {
  httpOrigin,
  type JoinLink,
  type ShareClient,
} from "@/lib/sharing/share-client";
import { formatStopKey, parseStopKey } from "@/lib/sharing/stop-key";
import type { HeldLock, LocksLike } from "@/lib/web-locks";
import { tryLock } from "@/lib/web-locks";

import { REMINDER_CHANGED_EVENT, recordFirstShare } from "./backup-reminders";
import type { IdbSecretStore, StopKeyState } from "./idb-secret-store";
import type { LibraryDb } from "./library-db";
import { type DocRow, STORES } from "./library-schema";
import type { WebDocSession } from "./web-doc-session";
import { shareUploadLockName } from "./web-lease";

/** What a call answers: the IPC contract's result, without IPC. */
export type HostResult<T> = IpcResult<T>;

export type { ShareBridge };

/** What the consent dialog shows; Share resolves true. */
export type WebConsentDetails = ConsentDetails & {
  /** Images the document references: they stay in this browser. */
  localImages: number;
};

export type AskConsent = (details: WebConsentDetails) => Promise<boolean>;

/** A share another tab says it stopped. */
export type StoppedShare = { docId: string; shareId: string };

/** The library's tabs telling each other a share stopped (BroadcastChannel). */
export type ShareBroadcast = {
  post(stopped: StoppedShare): void;
  listen(onStopped: (stopped: StoppedShare) => void): () => void;
};

const RETRYABLE: ReadonlySet<string> = new Set([
  "offline",
  "captive",
  "rate_limited",
  "server_error",
]);

const ok = <T>(value: T): HostResult<T> => ({ ok: true, value });
const fail = <T>(code: string): HostResult<T> => {
  const known = isErrorCode(code) ? code : "server_error";
  return { ok: false, error: { code: known, retryable: RETRYABLE.has(known) } };
};

function fromShare<T, U>(
  result: { ok: true; value: T } | { ok: false; code: ShareErrorCode },
  map: (value: T) => U,
): HostResult<U> {
  return result.ok ? ok(map(result.value)) : fail(result.code);
}

export type WebShareHostDeps = {
  db: LibraryDb;
  secrets: IdbSecretStore;
  client: ShareClient;
  session: WebDocSession;
  /** The tab's image store, unwrapped: a joiner's fetched images go here. */
  blobs: BlobStore;
  /** A Local copy of a document's current state (the fork on downgrade). */
  forkCopy(docId: string, state: Uint8Array): Promise<string>;
  /** Brings a document back from Trash (a held share joined again). */
  restoreDoc(docId: string, title: string): Promise<void>;
  locks: LocksLike | null;
  /** Null without BroadcastChannel: other tabs learn from the server. */
  broadcast?: ShareBroadcast | null;
};

export type WebShareHost = ShareBridge & {
  /** The share UI's consent dialog; null when it unmounts. */
  setConsent(ask: AskConsent | null): void;
  /** (Live) a join that hasn't received content yet (`awaitsFirstSync`). */
  awaitsFirstSync(docId: string): Promise<boolean>;
  /** Stops pending shares no open tab is uploading (at start-up). */
  recoverPending(): Promise<number>;
  /** The stop-sharing key of a share this library owns (Q2), or null. */
  stopKey(docId: string): Promise<string | null>;
  /**
   * Whether the share's key was saved (`saved`), or a reset replaced a
   * saved key (`stale`: Manage sharing offers the new one, §8.3).
   */
  stopKeyState(docId: string): Promise<StopKeyState | null>;
  setStopKeyState(docId: string, state: StopKeyState | null): Promise<void>;
  /** Stop a link with a key… (Q2): for a share this library may not hold. */
  stopWithKey(
    text: string,
  ): Promise<
    HostResult<"stopped" | "already_ended"> | { ok: false; error: "not_a_key" }
  >;
  /** Join (W10): a link's share into the library. */
  join(
    link: JoinLink,
  ): Promise<HostResult<{ docId: string; existing: boolean }>>;
  /** Stops listening to the other tabs (the library closes). */
  dispose(): void;
};

/** A share this tab began (or reset) and hasn't committed or cancelled. */
type Upload = { shareId: string; lock: HeldLock | null };

export function createWebShareHost(deps: WebShareHostDeps): WebShareHost {
  const { client, secrets, session } = deps;
  let askConsent: AskConsent | null = null;
  /** One consent dialog per tab. */
  let asking = false;
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  /** Resets waiting for their commit, with whether the old key was saved. */
  const resetting = new Map<string, boolean>();
  /** Shares this tab began and hasn't committed or cancelled, by doc. */
  const uploading = new Map<string, Upload>();

  /**
   * The document's upload lock: null without Web Locks (every tab is a
   * writer there, §4.3), `taken` while another tab uploads its share.
   */
  async function takeUploadLock(
    docId: string,
  ): Promise<HeldLock | null | "taken"> {
    if (!deps.locks) return null;
    return (await tryLock(deps.locks, shareUploadLockName(docId))) ?? "taken";
  }

  /** Records the pending share just begun; false if its row is gone. */
  async function trackUpload(
    docId: string,
    lock: HeldLock | null,
  ): Promise<boolean> {
    const row = await secrets.getRemote(docId);
    if (row?.status !== "pending") return false;
    uploading.set(docId, { shareId: row.shareId, lock });
    return true;
  }

  function finishUpload(docId: string): void {
    uploading.get(docId)?.lock?.release();
    uploading.delete(docId);
  }

  /** This tab's upload of `docId`, if its row still holds that share. */
  async function ownUpload(docId: string): Promise<Upload | null> {
    const upload = uploading.get(docId);
    if (!upload) return null;
    const row = await secrets.getRemote(docId);
    return row?.shareId === upload.shareId ? upload : null;
  }

  const emit = (channel: EventChannel, payload: unknown) => {
    for (const listener of listeners.get(channel) ?? []) listener(payload);
  };

  async function docRow(docId: string): Promise<DocRow | null> {
    return deps.db.run<DocRow | null>(
      [STORES.docs],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const request = tx.objectStore(STORES.docs).get(docId);
        request.onsuccess = guard(() =>
          done((request.result as DocRow | undefined) ?? null),
        );
      },
    );
  }

  /** The open document's state, read through the session. */
  async function stateOf(docId: string): Promise<Uint8Array> {
    const handle = session.open(docId);
    try {
      await new Promise<void>((resolve) => {
        const check = () => {
          const state = handle.getState();
          if (state.ready || state.error) {
            stop();
            resolve();
          }
        };
        const stop = handle.subscribe(check);
        check();
      });
      return Y.encodeStateAsUpdate(handle.doc);
    } finally {
      handle.release();
    }
  }

  async function awaitsFirstSync(docId: string): Promise<boolean> {
    const row = await secrets.getRemote(docId);
    if (
      !row ||
      row.owner ||
      (row.status !== "live" && row.status !== "view_only")
    )
      return false;
    return ((await docRow(docId))?.size_bytes ?? 0) === 0;
  }

  async function start(
    args: CallArgs<"share.start">,
  ): Promise<HostResult<CallResult<"share.start">>> {
    if (!askConsent || asking || uploading.has(args.docId))
      return fail("forbidden");
    asking = true;
    let lock: HeldLock | null = null;
    let tracked = false;
    try {
      const held = await secrets.getRemote(args.docId);
      if (held && held.status !== "pending") return fail("forbidden");
      // Held until the commit or cancel: no other tab may stop this upload.
      const taken = await takeUploadLock(args.docId);
      if (taken === "taken") return fail("forbidden");
      lock = taken;
      if (held) {
        // Its upload lock is free: the tab that began it closed before its
        // commit. Stop it, then share.
        await client.cancel(args.docId);
        if (await secrets.getRemote(args.docId)) return fail("forbidden");
      }
      const server = await client.info();
      if (!server.ok) return fail(server.code);
      if (!server.value.shares) return fail("shares_off");
      const [row, state] = await Promise.all([
        docRow(args.docId),
        stateOf(args.docId),
      ]);
      if (!row || row.trashed_at !== null) return fail("not_found");
      const details: WebConsentDetails = {
        title: row.title,
        docBytes: state.byteLength,
        imageBytes: 0,
        maxDocBytes: server.value.maxDocBytes,
        comments: 0,
        needsName: false,
        name: args.identity?.name ?? "",
        protection: "plain_text",
        images: null,
        localImages: args.hexes?.length ?? 0,
      };
      const accepted = await askConsent(details);
      if (!accepted) return ok({ started: false, connection: null });
      if (details.docBytes > details.maxDocBytes)
        return fail("document_too_large");
      const begun = await client.begin(args.docId);
      if (begun.ok) tracked = await trackUpload(args.docId, lock);
      if (begun.ok && !tracked) return fail("not_found");
      return fromShare(begun, (connection) => ({
        started: true,
        connection,
      }));
    } finally {
      asking = false;
      if (!tracked) lock?.release();
    }
  }

  async function state(docId: string): Promise<HostResult<ShareStateValue>> {
    const row = await secrets.getRemote(docId);
    if (!row) return ok(null);
    // Joined but never received content: it syncs before it may seed.
    const joining = await awaitsFirstSync(docId);
    return ok({
      shareId: row.shareId,
      role: row.role,
      owner: row.owner,
      status: joining ? "joining" : row.status,
      statusReason: row.statusReason,
    });
  }

  async function fetchAssets(
    docId: string,
    hexes: readonly string[],
  ): Promise<HostResult<ShareAssetFetchValue[]>> {
    const row = await secrets.getRemote(docId);
    if (!row) return ok(hexes.map((hex) => ({ hex, outcome: "unshared" })));
    const connection = await client.connection(docId);
    if (!connection.ok) return fail(connection.code);
    const remote = createShareBlobStore({
      origin: httpOrigin(connection.value.server),
      shareId: row.shareId,
      token: () => connection.value.token,
      // The library keeps what it fetched: no second cache.
      cache: false,
    });
    const outcomes: ShareAssetFetchValue[] = [];
    for (const hex of hexes as AssetHex[]) {
      const blob = await remote.get(hex);
      if (!blob) {
        outcomes.push({
          hex,
          outcome: outcomeOf(remote.missReason(hex)),
        } as ShareAssetFetchValue);
        continue;
      }
      try {
        // The bytes are verified against the hash: storing recomputes it.
        await deps.blobs.put(
          docId,
          new Uint8Array(await blob.arrayBuffer()),
          blob.type as AssetMime,
          "fetched",
        );
        outcomes.push({ hex, outcome: "stored" });
      } catch {
        outcomes.push({ hex, outcome: "invalid" } as ShareAssetFetchValue);
      }
    }
    return ok(outcomes);
  }

  async function fork(docId: string): Promise<HostResult<{ id: string }>> {
    // Only a share that turned view-only has edits to keep apart.
    const row = await secrets.getRemote(docId);
    if (row?.status !== "view_only") return fail("forbidden");
    const id = await deps.forkCopy(docId, await stateOf(docId));
    return ok({ id });
  }

  async function handle(
    channel: string,
    args: Record<string, unknown>,
  ): Promise<HostResult<unknown>> {
    const docId = String(args.docId ?? "");
    switch (channel) {
      // As desktop main answers it: no request (opening a document never
      // reaches the server). `shares` is the server's switch as the last
      // Share found it, true before one has; Share asks again each time.
      case "share.info":
        return ok({
          enabled: true,
          shares: client.knownShares() ?? true,
          protection: "plain_text",
        });
      case "share.start":
        return start(args as CallArgs<"share.start">);
      case "share.commit": {
        // Only the share this tab began: never one a later writer began.
        if (!(await ownUpload(docId))) return fail("not_found");
        const committed = await client.commit(docId);
        // A failed commit is cancelled next, still under the lock.
        if (!committed.ok) return fail(committed.code);
        finishUpload(docId);
        const wasReset = resetting.has(docId);
        const keyWasSaved = resetting.get(docId) === true;
        resetting.delete(docId);
        // The first share makes the backup reminder due (§8.2).
        if (!wasReset) await noteFirstShare();
        // The old key no longer works: Manage sharing offers the new one.
        if (keyWasSaved)
          await secrets
            .setStopKeyState(docId, committed.value.shareId, "stale")
            .catch(() => undefined);
        return fromShare(committed, (record) => ({ shareId: record.shareId }));
      }
      case "share.cancel": {
        const upload = await ownUpload(docId);
        resetting.delete(docId);
        if (upload) await client.cancel(docId);
        finishUpload(docId);
        return upload ? ok(null) : fail("not_found");
      }
      case "share.state":
        return state(docId);
      case "share.links":
        return fromShare(await client.links(docId), (links) => links);
      case "share.connection":
        return fromShare(await client.connection(docId), (value) => value);
      case "share.reset": {
        if (uploading.has(docId)) return fail("forbidden");
        const lock = await takeUploadLock(docId);
        if (lock === "taken") return fail("forbidden");
        const saved = (await secrets.stopKeyState(docId)) !== null;
        const reset = await client.resetLink(docId).catch((error: unknown) => {
          lock?.release();
          throw error;
        });
        if (!reset.ok || !(await trackUpload(docId, lock))) {
          lock?.release();
          return reset.ok ? fail("not_found") : fail(reset.code);
        }
        resetting.set(docId, saved);
        return ok(reset.value);
      }
      case "share.viewOnly":
        return fromShare(await client.makeViewOnly(docId), () => null);
      case "share.stop":
        return fromShare(await client.stopSharing(docId), () => null);
      case "share.stopSyncing":
        return fromShare(await client.stopSyncingHere(docId), () => null);
      case "share.setStatus": {
        const row = await secrets.getRemote(docId);
        if (!row || row.status === "pending") return fail("not_found");
        const next = args as CallArgs<"share.setStatus">;
        // This share's row only: a reset or a new share since stays as is.
        await secrets.setRemoteStatus({
          docId,
          status: next.status,
          statusReason: next.statusReason,
          shareId: row.shareId,
        });
        return ok(null);
      }
      case "share.fork":
        return fork(docId);
      // The web never uploads images (module comment).
      case "share.syncAssets":
        return ok({ total: 0, uploaded: 0, missingLocal: 0, refused: null });
      case "share.fetchAssets":
        return fetchAssets(docId, (args.hexes as string[]) ?? []);
      default:
        return fail("forbidden");
    }
  }

  /** Records the library's first share once; the reminder re-reads it. */
  async function noteFirstShare(): Promise<void> {
    const wrote = await recordFirstShare(deps.db, Date.now()).catch(
      () => false,
    );
    if (wrote && typeof window !== "undefined")
      window.dispatchEvent(new Event(REMINDER_CHANGED_EVENT));
  }

  /** The document a held share is in, restored from Trash; else null. */
  async function opened(
    link: JoinLink,
  ): Promise<HostResult<{ docId: string; existing: boolean }> | null> {
    const held = await client.heldShare(link);
    if (held.kind !== "held") return null;
    if (held.trashed)
      await deps.restoreDoc(
        held.docId,
        (await docRow(held.docId))?.title ?? "",
      );
    return ok({ docId: held.docId, existing: true });
  }

  // Another tab stopped a link with a key. Believed only once the
  // document holds no share here: a stray message, or one about a share
  // the document no longer holds, changes nothing (and never lets a join
  // still waiting for its first sync be seeded).
  const unlisten = deps.broadcast?.listen(({ docId }) => {
    void secrets.getRemote(docId).then(
      (row) => {
        if (!row) emit("share.stopped", { docId });
      },
      () => undefined,
    );
  });

  return {
    async invoke(channel, args) {
      try {
        return (await handle(
          channel,
          (args ?? {}) as Record<string, unknown>,
        )) as never;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        return fail(typeof code === "string" ? code : "server_error");
      }
    },
    on(channel, listener) {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set);
      const wrapped = listener as (payload: unknown) => void;
      set.add(wrapped);
      return () => {
        set.delete(wrapped);
      };
    },
    setConsent(ask) {
      askConsent = ask;
    },
    awaitsFirstSync,
    async recoverPending() {
      // Without Web Locks a pending share can't be told apart from one
      // another tab is uploading right now: leave it for a later start.
      if (!deps.locks) return 0;
      let cleared = 0;
      for (const row of await secrets.listRemotes()) {
        if (row.status !== "pending" || uploading.has(row.docId)) continue;
        const lock = await tryLock(deps.locks, shareUploadLockName(row.docId));
        if (!lock) continue;
        try {
          if (await client.cancel(row.docId)) cleared += 1;
        } finally {
          lock.release();
        }
      }
      return cleared;
    },
    async stopKey(docId) {
      const row = await secrets.getRemote(docId);
      if (!row?.owner || row.status === "pending") return null;
      const owner = await secrets.get(docId, "owner");
      return owner ? formatStopKey(row.shareId, owner) : null;
    },
    stopKeyState: (docId) => secrets.stopKeyState(docId),
    async setStopKeyState(docId, state) {
      const row = await secrets.getRemote(docId);
      if (row) await secrets.setStopKeyState(docId, row.shareId, state);
    },
    async stopWithKey(text) {
      const key = parseStopKey(text);
      if (!key) return { ok: false, error: "not_a_key" };
      const done = fromShare(
        await client.stopWithKey(key.shareId, key.ownerToken),
        (value) => value,
      );
      if (done.ok) {
        // A share this library still holds is over here too, as Stop
        // sharing leaves it: the document is Local again, and its tab
        // reads that.
        for (const row of await secrets.listRemotes()) {
          if (row.shareId !== key.shareId) continue;
          await secrets
            .deleteRemote({ docId: row.docId, shareId: key.shareId })
            .catch(() => undefined);
          emit("share.stopped", { docId: row.docId });
          deps.broadcast?.post({ docId: row.docId, shareId: key.shareId });
        }
      }
      return done;
    },
    async join(link) {
      // Already here: open it, out of Trash (as desktop's join does).
      const before = await opened(link);
      if (before) return before;
      const joined = await client.join(link);
      if (joined.ok) return ok(joined.value);
      // Another tab joined the same link at the same moment: its row won
      // the share id, so open that document.
      return (await opened(link)) ?? fail(joined.code);
    },
    dispose() {
      unlisten?.();
    },
  };
}
