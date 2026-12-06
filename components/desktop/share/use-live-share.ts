"use client";

/**
 * One document's live sharing, owned by the shell (P4.4b, #309 review): the
 * sync driver, the upload in flight and the share actions. It lives with
 * the open document, not the titlebar, so resizing the window or a platform
 * without a titlebar never stops a live document's sync.
 *
 * - Every await is followed by a generation check: once the document
 *   changes (or the shell unmounts), a late answer never starts a driver
 *   or sets state for the next one.
 * - `online` / `offline` events reach the driver (NAV_ONLINE / NAV_OFFLINE).
 * - Cancel aborts the upload; if the commit already went through, it says
 *   so honestly instead of claiming nothing was published. During a join
 *   (before its first sync) Cancel gives the join up (`JOIN_CANCELLED`):
 *   this device leaves the share, and a copy that never received anything
 *   goes to `onJoinCancelled` (the shell moves it to Trash); one that holds
 *   text stays here as a Local document.
 * - The Hocus provider is `import()`ed only when a document goes live.
 * - Images (P4.4d): a share uploads them first, with progress on the chip
 *   (`share.assetProgress`); while live, every sync and every local edit
 *   that adds an image (2 s later) reconciles them with the server, and a
 *   joiner fetches what it lacks (`LiveAssets`, retried on
 *   `asset_available`). A refusal leaves a notice, never an error.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { LiveAssets } from "@/lib/assets/live-assets";
import type { LiveShareDeps } from "@/lib/platform/desktop/live-share";
import type { DocSession } from "@/lib/platform/doc-session";
import { isJoining, LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";
import type { SyncDriver } from "@/lib/sync/sync-driver";
import { getUserIdentity } from "@/lib/user-identity";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

export type ManageAction = "reset" | "viewOnly" | "stop";

/** A share's image upload: `done` of `total` (P4.4d). */
export type ImageProgress = { done: number; total: number };

/** After a local edit that adds an image, the reconcile waits this long. */
export const IMAGE_SYNC_DEBOUNCE_MS = 2_000;

export type LiveShare = {
  /** Main has sharing on (`TINYDOCY_SHARING`); otherwise nothing shows. */
  enabled: boolean;
  /**
   * The last Share found sharing off on the server: the reason shows beside
   * Share, which stays pressable (each press asks the server again).
   */
  serverOff: boolean;
  /**
   * The document's share state is known: `share.info` answered and, for a
   * shared document, the driver runs with its role (or main has sharing
   * off). Until then `state` is a placeholder, never "this is Local".
   */
  resolved: boolean;
  state: SyncState;
  /** This device shared it: Copy link and Manage sharing apply. */
  owner: boolean;
  links: { role: string; url: string }[];
  notice: string | null;
  /** The Local copy a downgrade forked the offline edits into (P4.4c). */
  forkId: string | null;
  /** Images uploading for this document, or null (P4.4d). */
  progress: ImageProgress | null;
  openFork(): void;
  share(): void;
  cancel(): void;
  copyLink(): void;
  manage(action: ManageAction): void;
  retry(): void;
  keepAsLocal(): void;
  clearNotice(): void;
};

/** Waits before reading the share again: 0.5 s, doubling, at most 30 s. */
export function shareRetryMs(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt);
}

export const SERVER_OFF_REASON =
  "Sharing is turned off on the server right now. You can still send a copy.";

async function liveDeps(bridge: TinydocyBridge): Promise<LiveShareDeps> {
  const { hocusSyncAttachment } = await import(
    "@/lib/platform/desktop/hocus-sync-attachment"
  );
  return {
    invoke: bridge.invoke.bind(bridge) as LiveShareDeps["invoke"],
    attachment: hocusSyncAttachment,
    clock: {
      now: () => performance.now(),
      setTimer: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
    random: Math.random,
  };
}

export function useLiveShare(
  bridge: TinydocyBridge | undefined,
  session: DocSession,
  docId: string | null,
  /** Opens a document in this window (the fork's "Open it"). */
  onOpen?: (id: string) => void,
  /** The window's live image fetcher (P4.4d). */
  liveAssets?: LiveAssets,
  /**
   * A join was cancelled before anything arrived: this device left the
   * share and the copy is empty. The shell leaves it (Trash, the library).
   */
  onJoinCancelled?: (docId: string) => void,
): LiveShare {
  const [enabled, setEnabled] = useState(false);
  const [serverOff, setServerOff] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [state, setState] = useState<SyncState>(LOCAL);
  const [owner, setOwner] = useState(false);
  const [links, setLinks] = useState<{ role: string; url: string }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [forkId, setForkId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImageProgress | null>(null);
  /** The image refusal notice showing, so a later success can clear it. */
  const imageNotice = useRef<string | null>(null);
  const driver = useRef<SyncDriver | null>(null);
  const upload = useRef<AbortController | null>(null);
  /** Moves on with every document change: late answers check it. */
  const generation = useRef(0);
  /**
   * A Cancel of a join is running: leaving Joining doesn't mark the
   * document synced, because an empty copy is left, never seeded.
   */
  const cancellingJoin = useRef(false);

  const stopDriver = useCallback(() => {
    driver.current?.stop();
    driver.current = null;
  }, []);

  /**
   * Before the share row goes (Stop sharing, Keep as Local): no more
   * server updates, and what arrived is saved while it still counts as
   * theirs (#323 review).
   */
  const quiesce = useCallback(async () => {
    if (!docId) return;
    stopDriver();
    const handle = session.open(docId);
    try {
      await handle.flush();
    } catch {
      // Saving reports its own health; stopping goes on.
    } finally {
      handle.release();
    }
  }, [docId, session, stopDriver]);

  /**
   * Reads the share again after a failed read or open (`rate_limited`,
   * a busy worker): unresolved meanwhile, never Local (#355 review).
   */
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const goLiveRef = useRef<(mine: number) => Promise<void>>(async () => {});
  const retryLater = useCallback((mine: number) => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const wait = shareRetryMs(retries.current++);
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      if (generation.current === mine) void goLiveRef.current(mine);
    }, wait);
  }, []);

  /** Runs the driver over the stored share, if the document has one. */
  const goLive = useCallback(
    async (mine: number) => {
      if (!bridge || !docId) return;
      // One goLive at a time: a pending retry never runs beside a
      // share.stopped, share() or manage() one (#355 re-review).
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      stopDriver();
      /** What to give back if this run fails before a driver owns it. */
      const undo: (() => void)[] = [];
      const giveBack = () => {
        for (const step of undo.reverse()) step();
        undo.length = 0;
      };
      try {
        const deps = await liveDeps(bridge);
        if (generation.current !== mine) return;
        const stored = await bridge.invoke("share.state", { docId });
        if (generation.current !== mine) return;
        // Unknown, not Local: unresolved (comments stay unmounted), retried.
        if (!stored.ok) return retryLater(mine);
        const row = stored.value;
        setOwner(row?.owner === true);
        // Local only when this read says so: no share, or one still being made.
        if (row === null || row.status === "pending") {
          retries.current = 0;
          setResolved(true);
          return;
        }
        const handle = session.open(docId);
        undo.push(() => handle.release());
        const live = { docId, doc: handle.doc, awareness: handle.awareness };
        const flow = await import("@/lib/platform/desktop/live-share");
        let previous: SyncState = LOCAL;
        let current: SyncDriver | null = null;
        // Edits made while not online: the ones a view-only share won't take.
        const edits = flow.trackOfflineEdits(live.doc, () => {
          const now = current?.getState();
          return now?.kind === "live" && now.connection === "online";
        });
        undo.push(() => edits.stop());
        /** Uploads what the share lacks of this document's images. */
        const reconcile = async (recheck: boolean) => {
          const refused = await flow.syncLiveAssets(deps.invoke, live, {
            recheck,
          });
          if (generation.current !== mine) return;
          setProgress(null);
          const message = flow.imageRefusalNotice(refused);
          if (message) {
            imageNotice.current = message;
            setNotice(message);
          } else if (refused === null && imageNotice.current) {
            // Everything went up after all: the earlier warning is over.
            const stale = imageNotice.current;
            imageNotice.current = null;
            setNotice((current) => (current === stale ? null : current));
          }
        };
        let imageTimer: ReturnType<typeof setTimeout> | null = null;
        // A local edit that adds an image: reconcile 2 s later (spec §5.2).
        const onUpdate = (update: Uint8Array, origin: unknown) => {
          if (!flow.isLocalEdit(origin) || !flow.mayAddImage(update)) return;
          if (imageTimer) clearTimeout(imageTimer);
          imageTimer = setTimeout(() => {
            imageTimer = null;
            const now = current?.getState();
            if (now?.kind === "live" && now.connection === "online")
              void reconcile(false);
          }, IMAGE_SYNC_DEBOUNCE_MS);
        };
        live.doc.on("update", onUpdate);
        liveAssets?.attach(docId);
        const stopImages = () => {
          live.doc.off("update", onUpdate);
          if (imageTimer) clearTimeout(imageTimer);
          liveAssets?.detach(docId);
        };
        undo.push(stopImages);
        const onState = (value: SyncState) => {
          if (generation.current !== mine) return;
          if (flow.shouldFork(previous, value, edits.dirty())) {
            // Fork on downgrade (architecture §6.1): save first, then copy;
            // the edits count as kept only once the copy exists.
            void (async () => {
              try {
                await handle.flush();
                const copy = await bridge.invoke("share.fork", { docId });
                if (generation.current !== mine) return;
                if (!copy.ok) throw new Error(copy.error.code);
                edits.clear();
                setForkId(copy.value.id);
                setNotice(
                  "Your offline edits are in a Local copy. This document keeps them too, but they won't sync.",
                );
              } catch {
                if (generation.current === mine)
                  setNotice(
                    "Couldn't copy your offline edits. They're still in this document here; copy them out before closing it.",
                  );
              }
            })();
          }
          if (value.kind === "live" && value.connection === "online")
            edits.clear();
          // A join's first sync is over: the document may be seeded now.
          if (flow.leftJoining(previous, value) && !cancellingJoin.current)
            session.markSynced?.(docId);
          previous = value;
          // View-only refuses edits in the editor too (#323 review).
          session.setReadOnly?.(
            docId,
            value.kind === "view_only" ? "view_only" : null,
          );
          setState(value);
        };
        // This read's row: a second read that failed would look Local.
        let next: SyncDriver | null = null;
        try {
          next = await flow.openLive(deps, live, onState, row, {
            // Each sync: upload what the share lacks (an editor), then fetch
            // what this computer lacks, in document order (spec §5.2, §5.3).
            onSynced: (role) => {
              if (generation.current !== mine) return;
              // Any sync confirms the document, not only one that leaves
              // Joining. Main reports Joining until the server's first
              // update arrives, so this only repeats that confirmation.
              session.markSynced?.(docId);
              if (role === "edit") void reconcile(true);
              liveAssets?.reconnected(docId);
              liveAssets?.prefetch(docId, flow.collectAssetRefs(live.doc));
            },
            onAssetAvailable: (hex) => liveAssets?.available(hex),
          });
        } catch {
          next = null;
        }
        if (!next || generation.current !== mine) {
          next?.stop();
          giveBack();
          // A share whose driver didn't open: unresolved, tried again.
          if (generation.current === mine) retryLater(mine);
          return;
        }
        // The driver owns the handle and the edit tracking from here.
        undo.length = 0;
        retries.current = 0;
        current = next;
        previous = next.getState();
        session.setReadOnly?.(
          docId,
          previous.kind === "view_only" ? "view_only" : null,
        );
        const stop = next.stop.bind(next);
        next.stop = () => {
          stop();
          edits.stop();
          stopImages();
          session.setReadOnly?.(docId, null);
          handle.release();
        };
        driver.current = next;
        setState(next.getState());
        setResolved(true);
      } catch {
        // A chunk that didn't load, or a bridge call that threw: nothing
        // is held, and the share is read again (unresolved meanwhile).
        giveBack();
        if (generation.current === mine) retryLater(mine);
      }
    },
    [bridge, docId, liveAssets, session, stopDriver, retryLater],
  );
  goLiveRef.current = goLive;

  useEffect(() => {
    const mine = ++generation.current;
    cancellingJoin.current = false;
    setEnabled(false);
    setResolved(false);
    retries.current = 0;
    setForkId(null);
    setState(LOCAL);
    setLinks([]);
    setNotice(null);
    setOwner(false);
    setProgress(null);
    if (!bridge || !docId) return;
    void bridge.invoke("share.info", {}).then((info) => {
      if (generation.current !== mine) return;
      const on = info.ok || info.error.code !== "shares_off";
      setEnabled(on);
      setServerOff(info.ok && !info.value.shares);
      // A goLive that throws leaves it unresolved: comments stay unmounted
      // rather than open with the wrong role.
      if (on) void goLive(mine);
      else setResolved(true);
    });
    // Stopped or left elsewhere (a Trash prompt): re-read the share.
    const offStopped = bridge.on("share.stopped", (payload) => {
      if (payload.docId !== docId || generation.current !== mine) return;
      stopDriver();
      // No longer a share: a join that never synced may be seeded now.
      session.markSynced?.(docId);
      setResolved(false);
      setState(LOCAL);
      void goLive(mine);
    });
    // Main's image upload moved on (a share, or a reconcile).
    const offProgress = bridge.on("share.assetProgress", (payload) => {
      if (payload.docId !== docId || generation.current !== mine) return;
      setProgress(
        payload.done < payload.total
          ? { done: payload.done, total: payload.total }
          : null,
      );
    });
    const online = () => driver.current?.dispatch({ type: "NAV_ONLINE" });
    const offline = () => driver.current?.dispatch({ type: "NAV_OFFLINE" });
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      generation.current++;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      offStopped();
      offProgress();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      upload.current?.abort();
      upload.current = null;
      stopDriver();
    };
  }, [bridge, docId, goLive, session, stopDriver]);

  const share = useCallback(async () => {
    if (!bridge || !docId) return;
    const mine = generation.current;
    const controller = new AbortController();
    upload.current = controller;
    setNotice(null);
    const handle = session.open(docId);
    const live = { docId, doc: handle.doc, awareness: handle.awareness };
    try {
      const deps = await liveDeps(bridge);
      const flow = await import("@/lib/platform/desktop/live-share");
      if (generation.current !== mine) return;
      setState({ kind: "sharing" });
      const outcome = await flow.startShare(deps, live, {
        identity: getUserIdentity(),
        signal: controller.signal,
      });
      if (generation.current !== mine) return;
      setProgress(null);
      // `share.info` never asks the server; Share does. Off: say so and keep
      // Share pressable, so the next press asks again. Past the server's
      // check (live or declined at consent): it is on.
      if (outcome.kind === "failed" && outcome.code === "shares_off") {
        setServerOff(true);
        setState(LOCAL);
        return;
      }
      if (outcome.kind !== "failed") setServerOff(false);
      if (outcome.kind === "failed") {
        const message = flow.shareFailedNotice(outcome.code);
        if (message) setNotice(message);
      }
      if (outcome.kind === "live") {
        if (controller.signal.aborted)
          setNotice(
            "Sharing had already finished, so the link is live. Stop sharing to end it.",
          );
        await goLive(mine);
      } else if (outcome.kind === "declined" || controller.signal.aborted)
        setState(LOCAL);
      else setState({ kind: "local", shareFailed: true });
    } finally {
      handle.release();
      if (upload.current === controller) upload.current = null;
    }
  }, [bridge, docId, goLive, session]);

  const copyLink = useCallback(async () => {
    if (!bridge || !docId) return;
    const mine = generation.current;
    const result = await bridge.invoke("share.links", { docId });
    if (generation.current !== mine || !result.ok) return;
    setLinks(result.value);
    const pick =
      result.value.find((link) => link.role === "edit") ?? result.value[0];
    if (!pick) return;
    await navigator.clipboard.writeText(pick.url);
    setNotice(
      pick.role === "edit"
        ? "Link copied. Anyone with it can edit."
        : "View link copied. Anyone with it can read.",
    );
  }, [bridge, docId]);

  const manage = useCallback(
    async (action: ManageAction) => {
      if (!bridge || !docId) return;
      const mine = generation.current;
      setNotice(null);
      if (action === "stop") {
        await quiesce();
        if (generation.current !== mine) return;
        const stopped = await bridge.invoke("share.stop", { docId });
        if (generation.current !== mine) return;
        if (!stopped.ok) {
          setNotice(
            stopped.error.code === "offline"
              ? "Connect to stop sharing. Nobody can reach your copy here, but the link still works for others."
              : "Couldn't stop sharing. Try again.",
          );
          // Still shared: sync again.
          await goLive(mine);
          return;
        }
        setState(LOCAL);
        setLinks([]);
        return;
      }
      if (action === "viewOnly") {
        const done = await bridge.invoke("share.viewOnly", { docId });
        if (generation.current !== mine) return;
        if (!done.ok) {
          setNotice("Couldn't make it view-only. Try again.");
          return;
        }
        // Reconnect with the view token (#309 review).
        await goLive(mine);
        return;
      }
      // Reset: a new pending share, uploaded and committed like a first one.
      stopDriver();
      const handle = session.open(docId);
      try {
        const deps = await liveDeps(bridge);
        const { resetShare } = await import(
          "@/lib/platform/desktop/live-share"
        );
        if (generation.current !== mine) return;
        setState({ kind: "sharing" });
        const outcome = await resetShare(deps, {
          docId,
          doc: handle.doc,
          awareness: handle.awareness,
        });
        if (generation.current !== mine) return;
        setLinks([]);
        if (outcome.kind !== "live")
          setNotice(
            "Couldn't reset the link. The old link still works until you try again.",
          );
      } finally {
        handle.release();
        if (generation.current === mine) await goLive(mine);
      }
    },
    [bridge, docId, goLive, quiesce, session, stopDriver],
  );

  const keepAsLocal = useCallback(async () => {
    if (!bridge || !docId) return;
    const mine = generation.current;
    await quiesce();
    if (generation.current !== mine) return;
    const result = await bridge.invoke("share.stopSyncing", { docId });
    if (generation.current !== mine) return;
    if (!result.ok) {
      await goLive(mine);
      return;
    }
    session.markSynced?.(docId);
    setState(LOCAL);
  }, [bridge, docId, goLive, quiesce, session]);

  /**
   * Cancel during a join (the chip, or the first-sync skeleton): the
   * reducer's own way out (`JOIN_CANCELLED`, which closes the socket),
   * then this device leaves the share. If main can't forget it, the join
   * goes on as it was.
   */
  const cancelJoin = useCallback(async () => {
    const running = driver.current;
    if (!bridge || !docId || !running || !isJoining(running.getState())) return;
    const mine = generation.current;
    cancellingJoin.current = true;
    try {
      running.dispatch({ type: "JOIN_CANCELLED" });
      await quiesce();
      if (generation.current !== mine) return;
      const left = await bridge.invoke("share.stopSyncing", { docId });
      if (generation.current !== mine) return;
      if (!left.ok) {
        setNotice("Couldn't cancel joining. Try again.");
        cancellingJoin.current = false;
        await goLive(mine);
        return;
      }
      setState(LOCAL);
      const handle = session.open(docId);
      const empty =
        handle.doc.getXmlFragment(EDITOR_FRAGMENT_NAME).length === 0;
      handle.release();
      if (empty && onJoinCancelled) {
        onJoinCancelled(docId);
        return;
      }
      // Text from before this build's skeleton: kept here, as Local.
      session.markSynced?.(docId);
      setNotice("Stopped joining. Your copy is kept here as a Local document.");
    } finally {
      if (generation.current === mine) cancellingJoin.current = false;
    }
  }, [bridge, docId, goLive, onJoinCancelled, quiesce, session]);

  return {
    enabled,
    serverOff,
    resolved,
    state,
    owner,
    links,
    notice,
    forkId,
    progress,
    openFork: () => {
      if (forkId) onOpen?.(forkId);
    },
    share: () => void share(),
    cancel: () => {
      if (upload.current) upload.current.abort();
      else void cancelJoin();
    },
    copyLink: () => void copyLink(),
    manage: (action) => void manage(action),
    retry: () => driver.current?.dispatch({ type: "RETRY_NOW" }),
    keepAsLocal: () => void keepAsLocal(),
    clearNotice: () => setNotice(null),
  };
}
