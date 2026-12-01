"use client";

/**
 * Web Settings › Privacy (W13, sandbox only; preferences design §2.1 row
 * 24, §4.2): Share anonymous usage statistics (the consent the banner and
 * /privacy already keep, off until turned on, and locked off when the
 * browser sends Global Privacy Control or Do Not Track), Delete offline
 * copies… (with a confirmation step: documents open in this tab keep
 * their copy, other open tabs save theirs again, and offline edits in
 * documents open nowhere are lost), and the privacy policy.
 */
import { useEffect, useState } from "react";

import { NewTabPrivacyLink } from "@/components/site-page/privacy-link";
import { Button } from "@/components/ui/button";
import {
  ANALYTICS_CONSENT_EVENT,
  hasPrivacySignal,
  readConsent,
  saveConsent,
} from "@/lib/analytics";
import { GA_MEASUREMENT_ID } from "@/lib/analytics-config";

import { SettingRow, SettingSwitch } from "../controls";
import { type OfflineCopies, offlineCopies } from "./offline-copies";

export const DELETE_CONFIRM_TEXT =
  "Delete the offline copies in this browser? Documents open in this tab keep their copy, and other open tabs save theirs again. Edits made offline in documents that aren't open right now are lost.";

export const USAGE_HINTS = {
  on: "Counts pages visited, without document names or content. Off until you turn it on.",
  signal:
    "Your browser asks sites not to track you, so usage statistics stay off.",
} as const;

function UsageStatsRow() {
  const [state, setState] = useState<{
    granted: boolean;
    signal: boolean;
  } | null>(null);

  useEffect(() => {
    const sync = () =>
      setState({
        granted: readConsent() === "granted",
        signal: hasPrivacySignal(navigator),
      });
    sync();
    window.addEventListener(ANALYTICS_CONSENT_EVENT, sync);
    return () => window.removeEventListener(ANALYTICS_CONSENT_EVENT, sync);
  }, []);

  if (!GA_MEASUREMENT_ID) {
    return <p className="st-status">This site collects no usage data.</p>;
  }
  if (!state) return null;
  return (
    <SettingRow
      label="Share anonymous usage statistics"
      hint={state.signal ? USAGE_HINTS.signal : USAGE_HINTS.on}
      inline
    >
      {({ labelId, hintId }) => (
        <SettingSwitch
          labelId={labelId}
          hintId={hintId}
          checked={state.granted && !state.signal}
          disabled={state.signal}
          onChange={(on) => saveConsent(on ? "granted" : "denied")}
        />
      )}
    </SettingRow>
  );
}

type DeleteStatus = "idle" | "confirm" | "deleting" | "deleted" | "failed";

const DELETE_STATUS_TEXT: Partial<Record<DeleteStatus, string>> = {
  deleted: "Offline copies deleted from this browser.",
  failed:
    "Couldn't delete them. Clear this site's data in your browser settings.",
};

function OfflineCopiesRow({ copies }: { copies: OfflineCopies }) {
  const [status, setStatus] = useState<DeleteStatus>("idle");

  const onDelete = async () => {
    setStatus("deleting");
    try {
      // Same rule as `prune`'s `keep` argument: this tab's open documents
      // keep their copy; other tabs save theirs again when told.
      await copies.clear();
      setStatus("deleted");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <SettingRow
      label="Offline copies"
      hint="Documents you open are kept in this browser for 14 days so they work offline."
    >
      {({ hintId }) =>
        !copies.enabled ? (
          <p className="st-status">
            Offline copies are turned off on this site.
          </p>
        ) : (
          <div className="wst-stack">
            {status === "confirm" || status === "deleting" ? (
              <div
                role="group"
                aria-labelledby={`${hintId}-confirm`}
                className="wst-confirm"
              >
                <p id={`${hintId}-confirm`} className="st-status">
                  {DELETE_CONFIRM_TEXT}
                </p>
                <div className="st-buttons">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={status === "deleting"}
                    onClick={onDelete}
                  >
                    Delete offline copies
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={status === "deleting"}
                    onClick={() => setStatus("idle")}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="st-buttons">
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={hintId}
                  onClick={() => setStatus("confirm")}
                >
                  Delete offline copies…
                </Button>
              </div>
            )}
            <p role="status" className="st-hint">
              {DELETE_STATUS_TEXT[status] ?? ""}
            </p>
          </div>
        )
      }
    </SettingRow>
  );
}

export function PrivacyPane() {
  // The sandbox's own (`offline-copies.ts`); the web library has none.
  const copies = offlineCopies();
  return (
    <>
      <UsageStatsRow />
      {copies ? <OfflineCopiesRow copies={copies} /> : null}
      <p className="st-hint">
        <NewTabPrivacyLink className="wst-link">
          Privacy policy
          <span aria-hidden="true"> ↗</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </NewTabPrivacyLink>
      </p>
    </>
  );
}
