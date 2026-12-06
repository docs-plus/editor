"use client";

/**
 * The sharing chip in My documents (W10; plan §5.5, web library §8.3):
 * desktop's chip and popover (`share-control.tsx`) on the library's own
 * controls. The live state and actions come from `useLiveShare`, as on
 * desktop; this adds the web's Manage sharing footer and the stop-sharing
 * key (Q2 = a).
 *
 * - Links show cut short (`…/s/7f3a…`) and are copied only with Copy link.
 * - Reset, Make view-only and Stop ask first, in the popover.
 * - After a reset replaced a saved key, Manage sharing offers the new one.
 */
import { useCallback, useEffect, useState } from "react";

import {
  ACTION_LABELS,
  actionsFor,
  CONFIRM,
  shortLink,
} from "@/components/desktop/share/share-control";
import {
  type LiveShare,
  type ManageAction,
  SERVER_OFF_REASON,
} from "@/components/desktop/share/use-live-share";
import {
  type ChipAction,
  type ChipIcon,
  present,
} from "@/components/desktop/status-chip/present";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  CloudOffIcon,
  CloudUploadIcon,
  EyeIcon,
  GlobeIcon,
  LockIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "@/lib/icons";
import type { StopKeyState } from "@/lib/platform/web/library/idb-secret-store";
import { HEALTHY, readOnlyReasonOf } from "@/lib/sync/doc-sync-state";

import {
  MANAGE_FOOTER,
  STALE_KEY_LINE,
  webActionLabel,
  webChip,
} from "./share-copy";

const ICONS: Record<ChipIcon, typeof GlobeIcon> = {
  local: LockIcon,
  sharing: CloudUploadIcon,
  live: UsersIcon,
  offline: CloudOffIcon,
  paused: TriangleAlertIcon,
  view: EyeIcon,
  ended: GlobeIcon,
  removed: TriangleAlertIcon,
  readonly: LockIcon,
};

export type StopKeyControls = {
  state: () => Promise<StopKeyState | null>;
  /** Opens Save a stop-sharing key…. */
  open: () => void;
  /** Not now: the stale offer goes away. */
  dismiss: () => Promise<void>;
};

export function WebShareControl({
  live,
  title,
  phone,
  stopKey,
}: {
  live: LiveShare;
  title: string;
  phone: boolean;
  stopKey: StopKeyControls;
}) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [confirming, setConfirming] = useState<ManageAction | null>(null);
  const [keyState, setKeyState] = useState<StopKeyState | null>(null);
  const { clearNotice, owner, state } = live;

  const readKeyState = useCallback(() => {
    void stopKey.state().then(setKeyState, () => setKeyState(null));
  }, [stopKey]);
  // Fresh whenever the popover opens or the share moves on (a reset).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new share state is the trigger
  useEffect(() => {
    if (open && owner) readKeyState();
  }, [open, owner, state.kind, readKeyState]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setManaging(false);
      setConfirming(null);
      clearNotice();
    }
  };

  if (!live.enabled) return null;

  const view = webChip(
    present({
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
    }),
    state,
  );
  // Manage sharing is the owner's: a joiner has nothing to manage.
  const actions = actionsFor(state, owner, view.actions).filter(
    (action) =>
      action !== "show_comments" && (owner || action !== "manage_sharing"),
  );
  const shown =
    live.links.find((link) => link.role === "edit") ?? live.links[0];
  const Icon = ICONS[view.icon];
  const stale = owner && keyState === "stale";

  // The key's dialog takes the popover's place.
  const openKey = () => {
    onOpenChange(false);
    stopKey.open();
  };

  const act = (action: ChipAction) => {
    switch (action) {
      case "share":
      case "try_again":
      case "share_again":
        onOpenChange(false);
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
      case "keep_as_local":
        live.keepAsLocal();
        return;
      case "update":
        location.reload();
        return;
      default:
        return;
    }
  };

  // Local, not shared yet: Share right in the header, as desktop. On a
  // phone it is one of the header's icons. Never disabled for the server's
  // switch: each press asks the server again (as desktop, #469).
  if (state.kind === "local" && !state.shareFailed && live.resolved)
    return phone ? (
      <button
        type="button"
        className="lwp-icon"
        aria-label="Share live"
        title={live.serverOff ? SERVER_OFF_REASON : undefined}
        onClick={() => live.share()}
        data-testid="library-share"
      >
        <UsersIcon aria-hidden="true" />
      </button>
    ) : (
      <Button
        size="sm"
        variant="outline"
        className="lws-share-button"
        title={live.serverOff ? SERVER_OFF_REASON : undefined}
        onClick={() => live.share()}
        data-testid="library-share"
      >
        <UsersIcon aria-hidden="true" />
        <span>Share live</span>
      </Button>
    );
  if (!live.resolved) return null;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        className={phone ? "lwp-icon lws-chip" : "lw-chip lws-chip"}
        data-state={state.kind}
        data-connection={"connection" in state ? state.connection : undefined}
        data-testid="library-share-chip"
      >
        <Icon aria-hidden="true" />
        <span className={phone ? "sr-only" : undefined}>{view.word}</span>
        {stale ? <span className="lws-dot" aria-hidden="true" /> : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="lw-chip-popover lws-popover"
        aria-label="Sharing"
      >
        <p>{view.popover}</p>
        {shown ? (
          <p className="lws-link" title="The secret part is hidden">
            {shortLink(shown.url)}
          </p>
        ) : null}
        {live.notice ? (
          <p className="lws-notice" role="status">
            {live.notice}
          </p>
        ) : null}
        {actions.length > 0 ? (
          <div className="lws-actions">
            {actions.map((action) => (
              <Button
                key={action}
                size="sm"
                variant={action === actions[0] ? "default" : "outline"}
                onClick={() => act(action)}
                aria-expanded={
                  action === "manage_sharing" ? managing : undefined
                }
              >
                {webActionLabel(action, ACTION_LABELS[action])}
              </Button>
            ))}
          </div>
        ) : null}
        {stale && !managing ? (
          <div className="lws-stale" role="group" aria-label="Stop-sharing key">
            <p>{STALE_KEY_LINE}</p>
            <div className="lws-actions">
              <Button size="sm" variant="outline" onClick={openKey}>
                Save a stop-sharing key…
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void stopKey.dismiss().then(readKeyState, readKeyState)
                }
              >
                Not now
              </Button>
            </div>
          </div>
        ) : null}
        {managing && owner ? (
          <div className="lws-manage" role="group" aria-label="Manage sharing">
            <div className="lws-actions lws-actions-column">
              {(Object.keys(CONFIRM) as ManageAction[])
                .filter(
                  (action) =>
                    !(action === "viewOnly" && state.kind === "view_only"),
                )
                .map((action) => (
                  <Button
                    key={action}
                    size="sm"
                    variant="ghost"
                    className="lws-row"
                    onClick={() => setConfirming(action)}
                  >
                    {CONFIRM[action].label}
                  </Button>
                ))}
              <Button
                size="sm"
                variant="ghost"
                className="lws-row"
                onClick={openKey}
              >
                Save a stop-sharing key…
              </Button>
            </div>
            {stale ? <p className="lws-muted">{STALE_KEY_LINE}</p> : null}
            <p className="lws-muted">
              {keyState === "saved"
                ? "You saved a stop-sharing key for this link."
                : MANAGE_FOOTER}
            </p>
          </div>
        ) : null}
        {confirming ? (
          <div className="lws-confirm" role="group" aria-label="Confirm">
            <p>{CONFIRM[confirming].question}</p>
            <div className="lws-actions">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirming(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  const action = confirming;
                  setConfirming(null);
                  setManaging(false);
                  live.manage(action);
                }}
              >
                {CONFIRM[confirming].go}
              </Button>
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
