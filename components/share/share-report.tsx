"use client";

import { useEffect, useRef, useState } from "react";

import { SHARE_REPORT_REASONS } from "@/lib/sharing/share-report-reasons";
import { PRIVACY_CONTACT } from "@/lib/site-config";

type ShareReportDialogComponent =
  typeof import("@/components/share/share-report-dialog").ShareReportDialog;

/** The form loads only when the reader asks for it. */
const loadDialog = () =>
  import("@/components/share/share-report-dialog").then(
    (m) => m.ShareReportDialog,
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
 * Link props for the fallback. A mailto never leaves the page; the
 * privacy page opens in a new tab, because leaving `/s/` would lose the
 * link's secret, which lives only in this page's memory.
 */
export function shareReportFallbackProps(shareId: string, email: string) {
  const href = shareReportHref(shareId, email);
  return href.startsWith("mailto:")
    ? { href, rel: "noreferrer" }
    : { href, target: "_blank", rel: "noreferrer noopener" };
}

export const SHARE_REPORT_EMAIL_COPY = "Email a report";

/**
 * The Report button on `/s/` (P4.3, P4.2e): opens the report form, which
 * posts to the share server's report endpoint. The form is its own chunk,
 * loaded on the first click. If that load fails (offline, or a deploy
 * replaced the chunks), the button turns into the email fallback in place:
 * an uncaught chunk error would reach the app's error page and replace
 * the live view, losing the reader's link.
 */
export function ShareReportLink({
  shareId,
  threadId,
}: {
  shareId: string;
  threadId?: string;
}) {
  const [Dialog, setDialog] = useState<ShareReportDialogComponent | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const fallbackLink = useRef<HTMLAnchorElement>(null);

  // The button the reader just pressed is gone: keep keyboard and screen
  // reader focus on what replaced it.
  useEffect(() => {
    if (failed) fallbackLink.current?.focus();
  }, [failed]);

  function openReport() {
    setOpen(true);
    if (Dialog) return;
    loadDialog()
      .then((component) => setDialog(() => component))
      .catch(() => setFailed(true));
  }

  if (failed) {
    return (
      <a
        ref={fallbackLink}
        className="share-report"
        {...shareReportFallbackProps(shareId, PRIVACY_CONTACT.email)}
      >
        {SHARE_REPORT_EMAIL_COPY}
      </a>
    );
  }
  return (
    <>
      <button
        type="button"
        className="share-report"
        aria-haspopup="dialog"
        onClick={openReport}
      >
        Report
      </button>
      {Dialog && open && (
        <Dialog
          shareId={shareId}
          threadId={threadId}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}
