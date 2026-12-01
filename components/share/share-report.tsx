"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { SHARE_REPORT_REASONS } from "@/lib/sharing/share-report-reasons";

/** The form loads only when the reader asks for it. */
const ShareReportDialog = dynamic(
  () =>
    import("@/components/share/share-report-dialog").then(
      (m) => m.ShareReportDialog,
    ),
  { ssr: false },
);

/**
 * The email fallback when the share server can't take a report (sharing
 * off, unreachable): the share id (never the link's secret) and the
 * reasons to pick from; with no contact set, the privacy page's contact
 * section.
 */
export function shareReportHref(shareId: string, email: string): string {
  if (!email) return "/privacy";
  const subject = `Report a shared document (${shareId})`;
  const body = [
    `Shared document: ${shareId}`,
    "",
    `Reason (keep one): ${SHARE_REPORT_REASONS.map((r) => r.label).join(" / ")}`,
    "",
    "Details:",
  ].join("\n");
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * The Report button on `/s/` (P4.3, P4.2e): opens the report form, which
 * posts to the share server's report endpoint.
 */
export function ShareReportLink({
  shareId,
  threadId,
}: {
  shareId: string;
  threadId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="share-report"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Report
      </button>
      {open && (
        <ShareReportDialog
          shareId={shareId}
          threadId={threadId}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}
