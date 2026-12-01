"use client";

/**
 * The titlebar's sharing controls (P4.4b; plan §5.4, §5.5; details spec
 * §8): the status chip and its popover, the Share button, Copy link and
 * Manage sharing, for the document the window shows.
 *
 * - Renders nothing while main has sharing off (`share.info` answers
 *   `shares_off`), so a build with sharing dark shows no change.
 * - The chip is `present()` over the sync state, which comes only from the
 *   reducer: `startShare` and the `SyncDriver` (`openLive`) feed it.
 * - The Hocus provider is `import()`ed only when a document goes live or
 *   starts sharing, so a Local document never loads it.
 * - Leaving the document (another one opens, the window closes) aborts an
 *   upload in flight; main also stops a pending share when the window goes.
 * - Links are shown cut short (`…/s/7f3a…`) and copied only with Copy.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type ChipAction,
  present,
} from "@/components/desktop/status-chip/present";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { LiveShareDeps } from "@/lib/platform/desktop/live-share";
import type { DocSession } from "@/lib/platform/doc-session";
import {
  HEALTHY,
  LOCAL,
  readOnlyReasonOf,
  type SyncState,
} from "@/lib/sync/doc-sync-state";
import type { SyncDriver } from "@/lib/sync/sync-driver";
import { getUserIdentity } from "@/lib/user-identity";

/** A link as shown: host, path and the first 4 characters of the id. */
export function shortLink(url: string): string {
  try {
    const parsed = new URL(url);
    const id = parsed.pathname.split("/").at(-1) ?? "";
    return `${parsed.host}/s/${id.slice(0, 4)}…`;
  } catch {
    return "";
  }
}

const ACTION_LABELS: Record<ChipAction, string> = {
  share: "Share live…",
  open_settings: "Open Settings",
  cancel: "Cancel",
  try_again: "Try again",
  copy_link: "Copy link",
  manage_sharing: "Manage sharing",
  report: "Report",
  make_local_copy: "Make a Local copy",
  update: "Update",
  download_update: "Download update",
  try_now: "Try now",
  copy_diagnostics: "Copy diagnostics",
  show_comments: "Show Comments",
  retry: "Retry",
  open_fork: "Open it",
  keep_as_local: "Keep as Local",
  share_again: "Share again",
  open_link: "Open Link…",
};

/** What this component handles now; the rest arrive with their PRs. */
const HANDLED: ReadonlySet<ChipAction> = new Set([
  "share",
  "cancel",
  "try_again",
  "copy_link",
  "manage_sharing",
  "try_now",
  "retry",
  "keep_as_local",
  "share_again",
]);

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

export function ShareControl({
  bridge,
  session,
  docId,
  title,
}: {
  bridge: TinydocyBridge;
  session: DocSession;
  docId: string;
  title: string;
}) {
  const [enabled, setEnabled] = useState(false);
  /** The server has sharing off: Share stays visible but disabled (details §8.2). */
  const [serverOff, setServerOff] = useState(false);
  const [state, setState] = useState<SyncState>(LOCAL);
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [links, setLinks] = useState<{ role: string; url: string }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const driver = useRef<SyncDriver | null>(null);
  const upload = useRef<AbortController | null>(null);

  const target = useCallback(() => {
    const handle = session.open(docId);
    return {
      handle,
      live: { docId, doc: handle.doc, awareness: handle.awareness },
    };
  }, [session, docId]);

  /** Runs the driver over the stored share, if the document has one. */
  const goLive = useCallback(async () => {
    driver.current?.stop();
    driver.current = null;
    const { handle, live } = target();
    const deps = await liveDeps(bridge);
    const next = await (
      await import("@/lib/platform/desktop/live-share")
    ).openLive(deps, live, setState);
    if (!next) {
      handle.release();
      return;
    }
    const stop = next.stop.bind(next);
    next.stop = () => {
      stop();
      handle.release();
    };
    driver.current = next;
    setState(next.getState());
  }, [bridge, target]);

  useEffect(() => {
    let live = true;
    void bridge.invoke("share.info", {}).then((info) => {
      if (!live) return;
      // Off in main (`TINYDOCY_SHARING`), or the server off: nothing shows
      // until sharing is on (the server-off chip comes from the driver).
      const on = info.ok || info.error.code !== "shares_off";
      setEnabled(on);
      setServerOff(info.ok && !info.value.shares);
      if (on) void goLive();
    });
    return () => {
      live = false;
      upload.current?.abort();
      upload.current = null;
      driver.current?.stop();
      driver.current = null;
      setState(LOCAL);
      setOpen(false);
    };
  }, [bridge, goLive]);

  const share = useCallback(async () => {
    setOpen(false);
    const controller = new AbortController();
    upload.current = controller;
    const { handle, live } = target();
    try {
      const deps = await liveDeps(bridge);
      const { startShare } = await import("@/lib/platform/desktop/live-share");
      setState({ kind: "sharing" });
      const outcome = await startShare(deps, live, {
        identity: getUserIdentity(),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (outcome.kind === "live") await goLive();
      else if (outcome.kind === "declined") setState(LOCAL);
      else setState({ kind: "local", shareFailed: true });
    } finally {
      handle.release();
      if (upload.current === controller) upload.current = null;
    }
  }, [bridge, goLive, target]);

  const copyLink = useCallback(async () => {
    const result = await bridge.invoke("share.links", { docId });
    if (!result.ok) return;
    setLinks(result.value);
    const edit =
      result.value.find((link) => link.role === "edit") ?? result.value[0];
    if (!edit) return;
    await navigator.clipboard.writeText(edit.url);
    setNotice("Link copied. Anyone with it can edit.");
  }, [bridge, docId]);

  const manage = useCallback(
    async (action: "reset" | "viewOnly" | "stop") => {
      setManaging(false);
      if (action === "stop") {
        const stopped = await bridge.invoke("share.stop", { docId });
        if (!stopped.ok) {
          setNotice(
            stopped.error.code === "offline"
              ? "Connect to stop sharing. Nobody can reach your copy here, but the link still works for others."
              : "Couldn't stop sharing. Try again.",
          );
          return;
        }
        driver.current?.stop();
        driver.current = null;
        setState(LOCAL);
        return;
      }
      if (action === "viewOnly") {
        const done = await bridge.invoke("share.viewOnly", { docId });
        if (done.ok)
          driver.current?.dispatch({ type: "ROLE_VIEW", forkedEdits: false });
        return;
      }
      // Reset: a new pending share, uploaded and committed like a first one.
      driver.current?.stop();
      driver.current = null;
      const { handle, live } = target();
      try {
        const deps = await liveDeps(bridge);
        const { resetShare } = await import(
          "@/lib/platform/desktop/live-share"
        );
        setState({ kind: "sharing" });
        await resetShare(deps, live);
      } finally {
        handle.release();
        await goLive();
      }
    },
    [bridge, docId, goLive, target],
  );

  const act = useCallback(
    (action: ChipAction) => {
      switch (action) {
        case "share":
        case "try_again":
        case "share_again":
          void share();
          return;
        case "cancel":
          upload.current?.abort();
          return;
        case "copy_link":
          void copyLink();
          return;
        case "manage_sharing":
          setManaging((value) => !value);
          return;
        case "try_now":
        case "retry":
          driver.current?.dispatch({ type: "RETRY_NOW" });
          return;
        case "keep_as_local":
          void bridge.invoke("share.stopSyncing", { docId }).then((result) => {
            if (!result.ok) return;
            driver.current?.stop();
            driver.current = null;
            setState(LOCAL);
          });
          return;
        default:
          return;
      }
    },
    [bridge, copyLink, docId, share],
  );

  if (!enabled) return null;

  const view = present({
    sync: state,
    readOnly: readOnlyReasonOf(
      { libraryTooNew: false, docTooNew: false, unrepairable: false },
      state,
    ),
    health: HEALTHY,
    title,
  });
  const actions = view.actions.filter((action) => HANDLED.has(action));
  const edit = links.find((link) => link.role === "edit");

  return (
    <div className="dk-share" data-state={state.kind}>
      <button
        type="button"
        className="dk-chip"
        data-icon={view.icon}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {view.word}
        {view.warn ? <span aria-hidden="true"> ⚠</span> : null}
      </button>
      {state.kind === "local" ? (
        <button
          type="button"
          className="dk-share-button"
          disabled={serverOff}
          title={
            serverOff
              ? "Sharing is turned off on the server right now. You can still send a copy."
              : undefined
          }
          onClick={() => void share()}
        >
          Share
        </button>
      ) : null}
      {open ? (
        <div className="dk-share-popover" role="dialog" aria-label="Sharing">
          <p className="dk-share-text">{view.popover}</p>
          {edit ? (
            <p className="dk-share-link" title="The secret part is hidden">
              {shortLink(edit.url)}
            </p>
          ) : null}
          {notice ? (
            <p className="dk-share-notice" role="status">
              {notice}
            </p>
          ) : null}
          <div className="dk-share-actions">
            {actions.map((action) => (
              <button
                key={action}
                type="button"
                className="dk-share-action"
                onClick={() => act(action)}
              >
                {ACTION_LABELS[action]}
              </button>
            ))}
          </div>
          {managing ? (
            <div
              className="dk-share-actions"
              role="group"
              aria-label="Manage sharing"
            >
              <button
                type="button"
                className="dk-share-action"
                onClick={() => void manage("reset")}
              >
                Reset link…
              </button>
              <button
                type="button"
                className="dk-share-action"
                onClick={() => void manage("viewOnly")}
              >
                Make view-only for everyone…
              </button>
              <button
                type="button"
                className="dk-share-action"
                onClick={() => void manage("stop")}
              >
                Stop sharing…
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
