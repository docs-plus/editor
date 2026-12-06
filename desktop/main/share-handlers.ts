/**
 * `share.*` and `consent.*` (P4.4a; plan §5.4, details spec §8.2): main's
 * half of going live. Electron-free, like `doc-handlers.ts`, which serves
 * these handlers; the consent window itself is `consent-window.ts`.
 *
 * - **Who may call:** `share.*` only from a document window holding the
 *   document (main's registry), `consent.*` only from the consent window
 *   main opened for that request (`ipc.ts` sender kinds). The renderer
 *   never picks the server, never sees the owner secret, and gets its
 *   connection token only for a document it holds.
 * - **Consent first:** `share.start` opens the consent window over the
 *   document's window and waits. Only Share continues; closing the window,
 *   Esc or Cancel publishes nothing. One request per document window.
 * - **Identity moves on first share** (plan P4.0 row): if
 *   `meta('identity')` is empty, the name the consent window asked for, or
 *   else the window's own `tinydocy-user`, is stored there after the F2
 *   checks. A name F2 refuses is answered `invalid_argument`, and the
 *   window stays open to correct it.
 * - **Rate limits:** each window gets {@link SHARE_CALLS_PER_WINDOW} share
 *   calls per {@link SHARE_WINDOW_MS}, so a page can't loop share creation
 *   (the server's own limits stay the real check).
 * - **Logs** carry event names and codes only, never an id or a token.
 */

import { CARET_COLORS } from "@/lib/identity-rules";
import type { ShareResult } from "@/lib/platform/share-service";

import { fail, type IpcResult, ok } from "../shared/errors";
import type {
  CallArgs,
  ConsentDetails,
  IdentityValue,
  ShareAssetFetchValue,
  ShareAssetUploadValue,
  ShareConnectionValue,
  ShareStateValue,
} from "../shared/ipc-contract";
import { precheckRefusal } from "../shared/share-precheck";
import type { RemoteRow } from "../storage/engine/remotes";
import type { SafeFields } from "./diagnostics";
import { errorCodeOf, type StorageCall } from "./doc-handlers";
import { parseIdentityJson, validIdentity } from "./identity-handlers";
import type { JoinTarget } from "./join-link";
import { FixedWindowLimiter } from "./rate-limit";
import type { OpenDocRegistry } from "./registry";
import type { ShareAssetsMain } from "./share-assets";
import type { ShareServiceMain } from "./share-service";

export const SHARE_CALLS_PER_WINDOW = 30;
export const SHARE_WINDOW_MS = 10_000;
/**
 * Image calls (P4.4d) have their own budget: a joiner's views and retries
 * ask in batches, and must never starve Copy link or Stop sharing.
 */
export const ASSET_CALLS_PER_WINDOW = 60;

/** The person's answer in the consent window. */
export type ConsentAnswer = { accept: boolean; name?: string };

/**
 * Opens the consent window over `windowId` with `details` and resolves with
 * the answer; a window closed without one is a Cancel. The Electron side
 * routes `consent.info` / `consent.answer` back through {@link ConsentBroker}.
 */
export type AskConsent = (
  windowId: number,
  details: ConsentDetails,
  answer: (value: ConsentAnswer) => Promise<IpcResult<null>>,
) => Promise<void>;

/** A native question with its buttons; resolves with the chosen index (Cancel = last). */
export type AskPrompt = (
  windowId: number,
  prompt: {
    message: string;
    detail?: string;
    buttons: string[];
    /** The button Enter picks: never a destructive one. */
    defaultId?: number;
  },
) => Promise<number>;

export type ShareHandlerDeps = {
  registry: OpenDocRegistry;
  call: StorageCall;
  service: ShareServiceMain;
  /** Images in live documents (P4.4d); absent, documents share without them. */
  assets?: ShareAssetsMain;
  /** Sharing is on (`sharingOn`): otherwise every call answers `shares_off`. */
  enabled: boolean;
  protection: () => "os_keychain" | "plain_text";
  askConsent: AskConsent;
  /** Trash prompts (P4.4c): native dialogs over the window. */
  askPrompt?: AskPrompt;
  /** A share stopped or was left here: the window holding it stops syncing. */
  notifyStopped?: (docId: string) => void;
  log?: (event: string, fields?: SafeFields) => void;
  now?: () => number;
  /**
   * Test builds only (`test-hooks.ts` `joinSyncHold`): what a join that
   * never synced waits for before it may dial, so a spec holds the window
   * on its first-sync skeleton for as long as it needs.
   */
  holdFirstJoinSync?: () => Promise<void> | undefined;
};

/**
 * The open consent requests, by the consent window's id. The Electron side
 * registers a window when it creates it, and removes it when it closes.
 */
export class ConsentBroker {
  private readonly open = new Map<
    number,
    {
      details: ConsentDetails;
      answer: (value: ConsentAnswer) => Promise<IpcResult<null>>;
    }
  >();

  register(
    consentWindowId: number,
    details: ConsentDetails,
    answer: (value: ConsentAnswer) => Promise<IpcResult<null>>,
  ): void {
    this.open.set(consentWindowId, { details, answer });
  }

  forget(consentWindowId: number): void {
    this.open.delete(consentWindowId);
  }

  isConsentWindow(windowId: number): boolean {
    return this.open.has(windowId);
  }

  info(consentWindowId: number): IpcResult<ConsentDetails> {
    const request = this.open.get(consentWindowId);
    return request ? ok(request.details) : fail("forbidden");
  }

  async answer(
    consentWindowId: number,
    value: ConsentAnswer,
  ): Promise<IpcResult<null>> {
    const request = this.open.get(consentWindowId);
    if (!request) return fail("forbidden");
    return request.answer(value);
  }
}

/**
 * A joined share that never stored anything from the server (P4.5): it
 * syncs before it may be seeded or renamed. Main knows it from the row
 * itself (`received`, the document's first `remote` append), never from
 * the document's size: the schema stamp is stored before any sync.
 */
export function awaitsFirstSync(row: RemoteRow): boolean {
  return (
    !row.owner &&
    (row.status === "live" || row.status === "view_only") &&
    !row.received
  );
}

const fromShare = <T, U>(
  result: ShareResult<T>,
  map: (value: T) => U,
): IpcResult<U> => (result.ok ? ok(map(result.value)) : fail(result.code));

/** How long one Trash prompt's answer holds for the same request (its retries). */
export const ANSWER_TTL_MS = 60_000;

/**
 * The library calls `beforeLibrary` may ask about (Trash and Delete). Every
 * other call skips it and queues at once, in the order it arrived.
 */
export const PROMPTED_LIBRARY_CHANNELS: ReadonlySet<string> = new Set([
  "index.trashDoc",
  "index.purgeDoc",
  "index.trashFolder",
  "index.purgeFolder",
]);

export function createShareHandlers(deps: ShareHandlerDeps) {
  const log = deps.log ?? (() => {});
  const limiter = new FixedWindowLimiter(
    SHARE_CALLS_PER_WINDOW,
    SHARE_WINDOW_MS,
    deps.now,
  );
  const assetLimiter = new FixedWindowLimiter(
    ASSET_CALLS_PER_WINDOW,
    SHARE_WINDOW_MS,
    deps.now,
  );
  /** Document windows with a consent window open. */
  const asking = new Set<number>();
  /** Trash prompt answers, per window, channel and id (#323 review). */
  const answers = new Map<
    string,
    { result: IpcResult<never> | null; until: number }
  >();

  /**
   * Says why a request was refused, in the same native dialog: the
   * library's own message is generic (it is shared with the web).
   */
  const inform = async (windowId: number, message: string, detail: string) => {
    await deps.askPrompt?.(windowId, { message, detail, buttons: ["OK"] });
  };

  /** Stops a share for everyone; a failure is never retryable here. */
  const stopFor = async (
    windowId: number,
    docId: string,
  ): Promise<IpcResult<never> | null> => {
    const stopped = await deps.service.stopSharing(docId);
    if (!stopped.ok) {
      await inform(
        windowId,
        "Connect to stop sharing.",
        "Nobody can reach your copy here, but the link still works for others.",
      );
      return fail("share_unreachable");
    }
    deps.notifyStopped?.(docId);
    return null;
  };

  /** Leaves a joined share here, telling the window that holds it. */
  const leave = async (docId: string): Promise<void> => {
    const left = await deps.service.stopSyncingHere(docId);
    if (left.ok) deps.notifyStopped?.(docId);
  };

  /** One join per share at a time (#333 review). */
  const joining = new Map<string, Promise<IpcResult<{ docId: string }>>>();

  async function joinOnce(
    windowId: number,
    target: Extract<JoinTarget, { kind: "join" }>,
  ): Promise<IpcResult<{ docId: string }>> {
    return settle(async () => {
      // Already here (joined or shared before): open it, even offline,
      // and out of Trash. A link whose secret isn't the stored one is not
      // this share's link.
      const held = await deps.service.heldShare(target);
      if (held.kind === "mismatch") {
        await deps.askPrompt?.(windowId, {
          message: "TinyDocy can't open this link.",
          detail:
            "It doesn't match the live document you already have. Ask for a new link.",
          buttons: ["OK"],
        });
        return fail("invalid_argument");
      }
      if (held.kind === "held") {
        if (held.trashed) await deps.call("restoreDoc", { id: held.docId });
        return ok({ docId: held.docId });
      }
      const choice = await deps.askPrompt?.(windowId, {
        message: "Join this live document?",
        detail:
          target.role === "edit"
            ? "Anyone with the link can edit it, and your changes sync to everyone who has it. Names aren't verified. A copy is kept on this computer."
            : "You can read it as it changes. Ask for an edit link to make changes. A copy is kept on this computer.",
        buttons: ["Join", "Cancel"],
        defaultId: 0,
      });
      if (choice !== 0) return fail("cancelled");
      const joined = await deps.service.join(target);
      if (!joined.ok) {
        await deps.askPrompt?.(windowId, {
          message: "TinyDocy couldn't join this document.",
          detail:
            joined.code === "not_found" || joined.code === "sharing_stopped"
              ? "This live document doesn't exist anymore. Ask for a new link."
              : joined.code === "offline" || joined.code === "captive"
                ? "Connect to the internet, then open the link again."
                : "Try opening the link again in a moment.",
          buttons: ["OK"],
        });
        return fail(joined.code);
      }
      return ok({ docId: joined.value.docId });
    });
  }

  async function decide(
    windowId: number,
    channel: string,
    id: string,
  ): Promise<IpcResult<never> | null> {
    const ask = deps.askPrompt as AskPrompt;
    if (channel === "index.trashFolder" || channel === "index.purgeFolder") {
      const inside = await deps
        .call("sharesInFolder", { folderId: id })
        .catch(() => []);
      const owned = inside.filter((row) => row.owner);
      if (channel === "index.purgeFolder") {
        if (owned.length > 0) {
          await inform(
            windowId,
            "This folder holds a shared document whose link still runs.",
            "Delete that document on its own first, so you can choose whether to stop sharing it.",
          );
          return fail("live_share");
        }
        return null;
      }
      for (const row of inside) if (!row.owner) await leave(row.docId);
      if (owned.length === 0) return null;
      const choice = await ask(windowId, {
        message:
          owned.length === 1
            ? `Also stop sharing “${owned[0]?.title || "Untitled"}” for everyone?`
            : `Also stop sharing the ${owned.length} shared documents in this folder for everyone?`,
        detail: "Trash empties after 30 days.",
        buttons: ["Stop sharing", "Keep links running"],
        defaultId: 1,
      });
      if (choice !== 0) return null;
      for (const row of owned) {
        const refused = await stopFor(windowId, row.docId);
        if (refused) return refused;
      }
      return null;
    }
    // The rest of PROMPTED_LIBRARY_CHANNELS: index.trashDoc, index.purgeDoc.
    const row = await deps.call("getRemote", { docId: id }).catch(() => null);
    if (!row || row.status === "ended" || row.status === "removed") return null;
    if (row.status === "pending") {
      // Stop the unpublished share; if the server can't be told, keep it.
      return (await deps.service.cancel(id)) ? null : fail("share_unreachable");
    }
    if (!row.owner) {
      if (channel === "index.trashDoc") await leave(id);
      return null;
    }
    const { title } = await deps.call("shareSize", { docId: id });
    const name = title || "Untitled";
    if (channel === "index.trashDoc") {
      const choice = await ask(windowId, {
        message: `Also stop sharing “${name}” for everyone?`,
        detail: "Trash empties after 30 days.",
        buttons: ["Stop sharing", "Keep link running"],
        defaultId: 1,
      });
      return choice === 0 ? stopFor(windowId, id) : null;
    }
    // Delete for good: the purge's own checks first (it must be in Trash
    // and closed), so a refused purge never stops the share for nothing.
    if (deps.registry.docIds().includes(id)) return fail("document_open");
    const choice = await ask(windowId, {
      message: `Delete “${name}” for good?`,
      detail:
        "If you keep the link running, no one will be able to stop it. It keeps running as long as anyone edits it.",
      buttons: [
        "Stop sharing and delete",
        "Delete, keep link running",
        "Cancel",
      ],
      defaultId: 2,
    });
    if (choice === 0) return stopFor(windowId, id);
    if (choice === 1) {
      log("share_orphaned_by_delete");
      return null;
    }
    return fail("cancelled");
  }

  /** The gate every `share.*` call passes first; null to go on. */
  const gate = (
    windowId: number,
    docId: string | null,
    budget: FixedWindowLimiter = limiter,
  ): IpcResult<never> | null => {
    if (!deps.enabled) return fail("shares_off");
    if (budget.take(windowId) !== "ok") {
      log("share_rate_limited", { window: windowId });
      return fail("rate_limited");
    }
    if (docId !== null && !deps.registry.holds(docId, windowId))
      return fail("forbidden");
    return null;
  };

  const settle = async <T>(
    run: () => Promise<IpcResult<T>>,
  ): Promise<IpcResult<T>> => {
    try {
      return await run();
    } catch (error) {
      return fail(errorCodeOf(error));
    }
  };

  /** Stores the identity on first share: the asked name, else the window's own. */
  async function moveIdentity(
    asked: string | undefined,
    local: IdentityValue | undefined,
  ): Promise<IpcResult<null>> {
    const stored = parseIdentityJson(await deps.call("readIdentity", {}));
    if (stored && asked === undefined) return ok(null);
    const color =
      stored?.color ??
      validIdentity({ name: "x", color: local?.color })?.color ??
      CARET_COLORS[0];
    const name = asked ?? local?.name;
    const identity = validIdentity({ name, color });
    if (!identity) return fail("invalid_argument");
    await deps.call("writeIdentity", { json: JSON.stringify(identity) });
    log("identity_moved");
    return ok(null);
  }

  const byDoc =
    <T>(
      run: (docId: string) => Promise<IpcResult<T>>,
    ): ((windowId: number, args: { docId: string }) => Promise<IpcResult<T>>) =>
    async (windowId, { docId }) =>
      gate(windowId, docId) ?? settle(() => run(docId));

  return {
    // Every document window asks as it opens, so this sends no request
    // (plan Goal 1: nothing reaches the network unless the person asks).
    // Share asks the server (`share.start`); until it has, sharing there is
    // taken as on, and a Share that finds it off says so and stays
    // pressable, so the next press asks again.
    async info(windowId: number) {
      const refused = gate(windowId, null);
      if (refused) return refused;
      return ok({
        enabled: true,
        shares: deps.service.knownShares() ?? true,
        protection: deps.protection(),
      });
    },

    async start(
      windowId: number,
      args: CallArgs<"share.start">,
    ): Promise<
      IpcResult<{ started: boolean; connection: ShareConnectionValue | null }>
    > {
      const refused = gate(windowId, args.docId);
      if (refused) return refused;
      if (asking.has(windowId)) return fail("forbidden");
      // Taken before the first await: a second start from this window,
      // while this one reads storage or waits on consent, is refused.
      asking.add(windowId);
      type Started = {
        started: boolean;
        connection: ShareConnectionValue | null;
      };
      const result = settle<Started>(async () => {
        if (await deps.call("getRemote", { docId: args.docId }))
          return fail("forbidden");
        const server = await deps.service.info();
        if (!server.ok) return fail(server.code);
        if (!server.value.shares) return fail("shares_off");
        const [size, stored] = await Promise.all([
          deps.call("shareSize", { docId: args.docId }),
          deps.call("readIdentity", {}),
        ]);
        const identity = parseIdentityJson(stored);
        // The pre-check (P4.4d): the window's referenced images, sized here.
        const images =
          args.hexes && deps.assets
            ? await deps.assets.precheck(args.hexes, server.value.assets)
            : null;
        const details: ConsentDetails = {
          title: size.title,
          docBytes: size.docBytes,
          imageBytes: images ? images.bytes : size.imageBytes,
          maxDocBytes: server.value.maxDocBytes,
          comments: size.comments ?? 0,
          needsName: identity === null,
          name: identity?.name ?? args.identity?.name ?? "",
          protection: deps.protection(),
          images,
        };
        let accepted = false;
        try {
          await deps.askConsent(windowId, details, async (answer) => {
            if (!answer.accept) return ok(null);
            if (details.docBytes > details.maxDocBytes)
              return fail("document_too_large");
            // Images the server would refuse: the sheet said so already.
            if (details.images && precheckRefusal(details.images))
              return fail("too_large");
            const moved = await moveIdentity(
              details.needsName ? answer.name : undefined,
              args.identity,
            );
            if (moved.ok) accepted = true;
            return moved;
          });
        } finally {
          // Begin (below) has its own per-document lock in the service.
          asking.delete(windowId);
        }
        if (!accepted) {
          log("share_declined");
          return ok({ started: false, connection: null });
        }
        const begun = await deps.service.begin(args.docId);
        return fromShare(begun, (connection) => ({
          started: true,
          connection,
        }));
      });
      try {
        return await result;
      } finally {
        asking.delete(windowId);
      }
    },

    commit: byDoc(async (docId) =>
      fromShare(await deps.service.commit(docId), (record) => ({
        shareId: record.shareId,
      })),
    ),

    cancel: byDoc(async (docId) => {
      await deps.service.cancel(docId);
      return ok(null);
    }),

    state: byDoc(async (docId): Promise<IpcResult<ShareStateValue>> => {
      const row = await deps.call("getRemote", { docId });
      if (!row) return ok(null);
      return ok({
        shareId: row.shareId,
        role: row.role,
        owner: row.owner,
        status: awaitsFirstSync(row) ? "joining" : row.status,
        statusReason: row.statusReason,
      });
    }),

    links: byDoc(async (docId) =>
      fromShare(await deps.service.links(docId), (links) => links),
    ),
    connection: byDoc(async (docId) => {
      if (deps.holdFirstJoinSync) {
        const row = await deps.call("getRemote", { docId });
        if (row && awaitsFirstSync(row)) await deps.holdFirstJoinSync();
      }
      return fromShare(await deps.service.connection(docId), (value) => value);
    }),
    // The new share is pending: the window uploads and commits it (P4.4b).
    reset: byDoc(async (docId) =>
      fromShare(await deps.service.resetLink(docId), (value) => value),
    ),
    viewOnly: byDoc(async (docId) =>
      fromShare(await deps.service.makeViewOnly(docId), () => null),
    ),
    stop: byDoc(async (docId) =>
      fromShare(await deps.service.stopSharing(docId), () => null),
    ),
    stopSyncing: byDoc(async (docId) =>
      fromShare(await deps.service.stopSyncingHere(docId), () => null),
    ),

    /**
     * The driver's persisted state (P4.4b). Never touches a pending share
     * (only `commit` makes it live) or creates a row.
     */
    async setStatus(
      windowId: number,
      args: CallArgs<"share.setStatus">,
    ): Promise<IpcResult<null>> {
      const refused = gate(windowId, args.docId);
      if (refused) return refused;
      return settle(async () => {
        const row = await deps.call("getRemote", { docId: args.docId });
        if (!row || row.status === "pending") return fail("not_found");
        // This share's row only: a reset or a new share since stays as is.
        await deps.call("setRemoteStatus", {
          docId: args.docId,
          status: args.status,
          statusReason: args.statusReason,
          shareId: row.shareId,
        });
        return ok(null);
      });
    },

    /**
     * Trash prompts (P4.4c; plan §5.3 "Live documents in Trash"), before a
     * library call that trashes or deletes documents reaches storage:
     * - trashing a document you shared asks whether to stop sharing it;
     *   trashing a folder asks once for every shared document inside;
     * - deleting one for good while its link runs warns that nobody could
     *   stop it, and offers to stop it first; Cancel (the default) keeps
     *   it (`cancelled`, which the library drops quietly);
     * - deleting a folder holding a link only this device can stop is
     *   refused (`live_share`) until each document is dealt with alone;
     * - trashing a document you joined only stops syncing on this device.
     * Refusals are never retryable: a stop that can't reach the server is
     * `share_unreachable` ("Connect to stop sharing"), and the answer is
     * kept per request, so a retried call never asks twice. A stopped
     * share tells the window holding it (`notifyStopped`).
     */
    async beforeLibrary(
      windowId: number,
      channel: string,
      args: unknown,
    ): Promise<IpcResult<never> | null> {
      if (!deps.enabled || !deps.askPrompt) return null;
      if (!PROMPTED_LIBRARY_CHANNELS.has(channel)) return null;
      const id = (args as { id?: unknown }).id;
      if (typeof id !== "string") return null;
      const key = `${windowId}:${channel}:${id}`;
      const remembered = answers.get(key);
      if (remembered && remembered.until > (deps.now?.() ?? Date.now()))
        return remembered.result;
      const result = await decide(windowId, channel, id);
      answers.set(key, {
        result,
        until: (deps.now?.() ?? Date.now()) + ANSWER_TTL_MS,
      });
      return result;
    },

    /**
     * Join (P4.5; plan §5.4): a link from outside (`tinydocy://`) or Open
     * Link…. A document this library already has opens at once. Otherwise
     * the person confirms in a native dialog first, then main checks the
     * link against the server and records it. A refused link (another
     * server, a newer build, a truncated one, a share that ended) is
     * explained in the same dialog; nothing is created.
     */
    async join(
      windowId: number,
      target: JoinTarget,
    ): Promise<IpcResult<{ docId: string }>> {
      if (!deps.enabled) return fail("shares_off");
      if (limiter.take(windowId) !== "ok") return fail("rate_limited");
      if (target.kind === "refused") {
        await deps.askPrompt?.(windowId, {
          message: "TinyDocy can't open this link.",
          detail: target.message,
          buttons: ["OK"],
        });
        return fail("invalid_argument");
      }
      // The same share asked twice while the first is running (a double
      // click, a link opened twice): one question, one document.
      const running = joining.get(target.shareId);
      if (running) return running;
      const work = joinOnce(windowId, target);
      joining.set(target.shareId, work);
      try {
        return await work;
      } finally {
        joining.delete(target.shareId);
      }
    },

    /**
     * Fork on downgrade (P4.4c; architecture §6.1): the window flushed the
     * document, which holds edits the view-only share will never accept;
     * they become a Local copy. Holder-checked; answers the copy's id.
     */
    async fork(
      windowId: number,
      args: { docId: string },
    ): Promise<IpcResult<{ id: string }>> {
      const refused = gate(windowId, args.docId);
      if (refused) return refused;
      return settle(async () => {
        // Only a share that turned view-only has edits to keep apart.
        const row = await deps.call("getRemote", { docId: args.docId });
        if (row?.status !== "view_only") return fail("forbidden");
        // The fork keeps the comments, so the discussion of the offline
        // edits it saves stays with them. The copy has a new lineage, so
        // this device's author id there is new: as its owner you still
        // resolve or delete any thread, but can't edit your own earlier
        // messages (comments §6.1, SEC-002).
        const copy = await deps.call("duplicateDoc", {
          id: args.docId,
          keepComments: true,
        });
        log("share_forked");
        return ok({ id: copy.id });
      });
    },

    /**
     * Uploads the images the share lacks (P4.4d): a pending share's, before
     * its document, and a live one's on every reconcile. Holder-checked,
     * on the image budget.
     */
    async syncAssets(
      windowId: number,
      args: CallArgs<"share.syncAssets">,
    ): Promise<IpcResult<ShareAssetUploadValue>> {
      const refused = gate(windowId, args.docId, assetLimiter);
      if (refused) return refused;
      const assets = deps.assets;
      if (!assets) return fail("shares_off");
      return settle(async () =>
        ok(
          await assets.upload(args.docId, args.hexes, {
            recheck: args.recheck === true,
          }),
        ),
      );
    },

    /** A joiner's missing images, fetched and stored by main (P4.4d). */
    async fetchAssets(
      windowId: number,
      args: CallArgs<"share.fetchAssets">,
    ): Promise<IpcResult<ShareAssetFetchValue[]>> {
      const refused = gate(windowId, args.docId, assetLimiter);
      if (refused) return refused;
      const assets = deps.assets;
      if (!assets) return fail("shares_off");
      return settle(async () =>
        ok(await assets.download(args.docId, args.hexes)),
      );
    },

    /** The window closed or reloaded: a pending share it began is stopped. */
    async closeWindow(docIds: readonly string[]): Promise<void> {
      for (const docId of docIds) await deps.service.cancel(docId);
    },
  };
}

export type ShareHandlers = ReturnType<typeof createShareHandlers>;
