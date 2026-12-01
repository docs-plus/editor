"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n/t-core";
import { clearOfflineData, OFFLINE_CACHE_ENABLED } from "@/lib/offline";

type Status = "idle" | "deleting" | "deleted" | "failed";

function statusText(status: Status): string {
  if (status === "deleted") {
    return t("pwa.data.deleted", "Offline copies deleted from this browser.");
  }
  if (status === "failed") {
    return t(
      "pwa.data.failed",
      "Couldn't delete them. Clear this site's data in your browser settings.",
    );
  }
  return "";
}

/** Lets visitors remove every offline document copy from this browser. */
export function OfflineDataControl() {
  const [status, setStatus] = useState<Status>("idle");

  if (!OFFLINE_CACHE_ENABLED) {
    return (
      <p>
        {t("pwa.data.off", "Offline copies are turned off on this deployment.")}
      </p>
    );
  }

  const onDelete = async () => {
    setStatus("deleting");
    try {
      // Same rule as `prune`'s `keep` argument: what this tab has open or
      // unsynced, which on /privacy is nothing. Every other open tab is
      // told and saves its open documents' copies again at once.
      await clearOfflineData(new Set());
      setStatus("deleted");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        size="sm"
        variant="outline"
        disabled={status === "deleting"}
        onClick={onDelete}
      >
        {t("pwa.data.delete", "Delete offline copies")}
      </Button>
      <p role="status" aria-live="polite">
        {statusText(status)}
      </p>
    </div>
  );
}
