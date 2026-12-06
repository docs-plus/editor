"use client";

/**
 * The sharing controls (P4.4b; plan §5.4, §5.5; details spec §8): the
 * status chip and its popover, the Share button, Copy link and Manage
 * sharing, for the document the window shows. Presentational: the live
 * state and the actions come from `useLiveShare`, which the shell owns.
 *
 * - The chip is `present()` over the sync state.
 * - Links are shown cut short (`…/s/7f3a…`) and copied only with Copy.
 * - Reset, Make view-only and Stop ask first, in the popover.
 * - The popover takes focus, closes on Escape (focus back to the chip) and
 *   on a click outside it.
 */
import { useEffect, useId, useRef, useState } from "react";

import {
  type ChipAction,
  present,
} from "@/components/desktop/status-chip/present";
import {
  HEALTHY,
  readOnlyReasonOf,
  type SyncState,
} from "@/lib/sync/doc-sync-state";

import {
  type ImageProgress,
  type LiveShare,
  type ManageAction,
  SERVER_OFF_REASON,
} from "./use-live-share";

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

/** The popover's progress line (spec §7 "Sharing progress"). */
export function uploadingImages(progress: ImageProgress): string {
  return `Uploading images: ${progress.done} of ${progress.total}`;
}

/** The chip's short form of it. */
export function imageCount(progress: ImageProgress): string {
  return `${progress.done}/${progress.total}`;
}

export const ACTION_LABELS: Record<ChipAction, string> = {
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
  "open_fork",
  "share",
  "cancel",
  "try_again",
  "copy_link",
  "manage_sharing",
  "try_now",
  "retry",
  "show_comments",
  "keep_as_local",
  "share_again",
]);

export const CONFIRM: Record<
  ManageAction,
  { label: string; question: string; go: string }
> = {
  reset: {
    label: "Reset link…",
    question:
      "Reset the link? Both links change, and the old ones stop working for everyone.",
    go: "Reset link",
  },
  viewOnly: {
    label: "Make view-only for everyone…",
    question:
      "Make it view-only for everyone? People with the link can still read it.",
    go: "Make view-only",
  },
  stop: {
    label: "Stop sharing…",
    question:
      "Stop sharing for everyone? The link stops working. Your copy is kept here.",
    go: "Stop sharing",
  },
};

/** The popover's actions: a view-only owner still manages the share. */
export function actionsFor(
  state: SyncState,
  owner: boolean,
  from: readonly ChipAction[],
): ChipAction[] {
  const list = from.filter((action) => HANDLED.has(action));
  if (owner && state.kind === "view_only")
    for (const extra of ["copy_link", "manage_sharing"] as const)
      if (!list.includes(extra)) list.push(extra);
  return list;
}

export function ShareControl({
  live,
  title,
  onShowComments,
}: {
  live: LiveShare;
  title: string;
  /** Show Comments (Paused, `comments_full`): opens the Comments panel. */
  onShowComments?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [confirming, setConfirming] = useState<ManageAction | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const offId = useId();
  const { clearNotice } = live;

  useEffect(() => {
    if (!open) return;
    popover.current?.querySelector<HTMLElement>("button")?.focus();
    const shut = (focusChip: boolean) => {
      setOpen(false);
      setManaging(false);
      setConfirming(null);
      clearNotice();
      if (focusChip) chip.current?.focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      shut(true);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !chip.current?.contains(target))
        shut(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open, clearNotice]);

  if (!live.enabled) return null;
  const { state } = live;

  const view = present({
    // A forked downgrade says where the offline edits went (P4.4c).
    sync:
      state.kind === "view_only" && live.forkId
        ? { kind: "view_only", forkedEdits: true }
        : state,
    readOnly: readOnlyReasonOf(
      { libraryTooNew: false, docTooNew: false, unrepairable: false },
      state,
    ),
    health: HEALTHY,
    title,
  });
  const actions = actionsFor(state, live.owner, view.actions);
  const shown =
    live.links.find((link) => link.role === "edit") ?? live.links[0];

  const act = (action: ChipAction) => {
    switch (action) {
      case "share":
      case "try_again":
      case "share_again":
        setOpen(false);
        live.share();
        return;
      case "cancel":
        live.cancel();
        return;
      case "copy_link":
        live.copyLink();
        return;
      case "manage_sharing":
        setManaging((value) => !value);
        setConfirming(null);
        return;
      case "try_now":
      case "retry":
        live.retry();
        return;
      case "open_fork":
        live.openFork();
        return;
      case "show_comments":
        setOpen(false);
        onShowComments?.();
        return;
      case "keep_as_local":
        live.keepAsLocal();
        return;
      default:
        return;
    }
  };

  return (
    <div className="dk-share" data-state={state.kind}>
      <button
        ref={chip}
        type="button"
        className="dk-chip"
        data-icon={view.icon}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {view.word}
        {view.warn ? <span aria-hidden="true"> ⚠</span> : null}
        {live.progress ? (
          <span className="dk-chip-count">{imageCount(live.progress)}</span>
        ) : null}
      </button>
      {state.kind === "local" ? (
        <>
          {/* Never disabled for the server's switch: each press asks the
              server again, so Share comes back once sharing is on there. */}
          <button
            type="button"
            className="dk-share-button"
            aria-describedby={live.serverOff ? offId : undefined}
            onClick={() => live.share()}
          >
            Share
          </button>
          {live.serverOff ? (
            <span id={offId} className="dk-share-off">
              {SERVER_OFF_REASON}
            </span>
          ) : null}
        </>
      ) : null}
      {open ? (
        <div
          ref={popover}
          className="dk-share-popover"
          role="dialog"
          aria-label="Sharing"
        >
          <p className="dk-share-text">{view.popover}</p>
          {live.progress ? (
            <div className="dk-share-progress" role="status">
              <span>{uploadingImages(live.progress)}</span>
              <progress
                max={live.progress.total}
                value={live.progress.done}
                aria-hidden="true"
              />
            </div>
          ) : null}
          {shown ? (
            <p className="dk-share-link" title="The secret part is hidden">
              {shortLink(shown.url)}
            </p>
          ) : null}
          {live.notice ? (
            <p className="dk-share-notice" role="status">
              {live.notice}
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
          {managing && live.owner ? (
            <div
              className="dk-share-actions"
              role="group"
              aria-label="Manage sharing"
            >
              {(Object.keys(CONFIRM) as ManageAction[])
                .filter(
                  (action) =>
                    !(action === "viewOnly" && state.kind === "view_only"),
                )
                .map((action) => (
                  <button
                    key={action}
                    type="button"
                    className="dk-share-action"
                    onClick={() => setConfirming(action)}
                  >
                    {CONFIRM[action].label}
                  </button>
                ))}
            </div>
          ) : null}
          {confirming ? (
            <div className="dk-share-confirm" role="group" aria-label="Confirm">
              <p className="dk-share-text">{CONFIRM[confirming].question}</p>
              <div className="dk-share-actions">
                <button
                  type="button"
                  className="dk-share-action"
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="dk-share-action dk-share-danger"
                  onClick={() => {
                    const action = confirming;
                    setConfirming(null);
                    setManaging(false);
                    live.manage(action);
                  }}
                >
                  {CONFIRM[confirming].go}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
