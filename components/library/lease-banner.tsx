"use client";

/**
 * The banner above a library document that another tab edits (web library
 * §4.2, §9, W3): "Open in another tab" with **Edit here**, the unanswered
 * handoff with **Edit here anyway**, "Editing moved to another tab", and
 * the one-time "no Web Locks" note. Promotion and a finished Edit here are
 * polite announcements, not banners. Focus never moves on its own; Edit
 * here moves it to the editor once this tab writes (`onEditingHere`).
 */
import "./library.css";

import { useEffect, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import type {
  DocLeaseControl,
  LeaseState,
} from "@/lib/platform/web/library/web-doc-session";

import { LEASE_COPY } from "./lease-copy";

const NONE: LeaseState = { role: "pending", notice: null };
const subscribeNone = () => () => {};
const getNone = () => NONE;

export type LeaseBannerProps = {
  lease: DocLeaseControl | null;
  /** Called once this tab writes after Edit here: focus the editor at its caret. */
  onEditingHere?: () => void;
};

export function LeaseBanner({ lease, onEditingHere }: LeaseBannerProps) {
  const state = useSyncExternalStore(
    lease ? lease.subscribe : subscribeNone,
    lease ? lease.getState : getNone,
    getNone,
  );
  const notice = state.notice;

  useEffect(() => {
    if (!lease) return;
    if (notice === "promoted") {
      announce(LEASE_COPY.promoted);
      lease.dismiss();
    } else if (notice === "editing_here") {
      announce(LEASE_COPY.editingHere);
      onEditingHere?.();
      lease.dismiss();
    }
  }, [lease, notice, onEditingHere]);

  if (!lease || !notice) return null;

  switch (notice) {
    case "open_elsewhere":
    case "asking":
    case "moved":
      return (
        <div className="lib-banner" role="status" data-lease={notice}>
          <p className="lib-banner-text">
            {notice === "moved" ? LEASE_COPY.moved : LEASE_COPY.openElsewhere}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={lease.editHere}
            disabled={notice === "asking"}
          >
            Edit here
          </Button>
        </div>
      );
    case "unanswered":
      return (
        <div className="lib-banner" role="status" data-lease={notice}>
          <p className="lib-banner-text">{LEASE_COPY.unanswered}</p>
          <Button size="sm" variant="outline" onClick={lease.editHereAnyway}>
            Edit here anyway
          </Button>
          <Button size="sm" variant="ghost" onClick={lease.cancel}>
            Cancel
          </Button>
        </div>
      );
    case "no_locks":
      return (
        <div className="lib-banner" role="status" data-lease={notice}>
          <p className="lib-banner-text">{LEASE_COPY.noLocks}</p>
          <Button size="sm" variant="outline" onClick={lease.dismiss}>
            OK
          </Button>
        </div>
      );
    default:
      return null;
  }
}
