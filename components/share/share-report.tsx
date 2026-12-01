import { PRIVACY_CONTACT } from "@/lib/site-config";

/** Report reasons (plan §6 "Abuse reporting"), listed in the email. */
export const SHARE_REPORT_REASONS = [
  "Illegal content",
  "Spam or scam",
  "An image in this document",
  "Something else",
] as const;

/**
 * The Report link on `/s/` (P4.3). Until the server's report endpoint
 * ships (P4.2e), it opens an email to the operator's contact with the share
 * id (never the link's secret) and the reasons to pick from; with no
 * contact set, it points at the privacy page's contact section.
 */
export function shareReportHref(shareId: string, email: string): string {
  if (!email) return "/privacy";
  const subject = `Report a shared document (${shareId})`;
  const body = [
    `Shared document: ${shareId}`,
    "",
    `Reason (keep one): ${SHARE_REPORT_REASONS.join(" / ")}`,
    "",
    "Details:",
  ].join("\n");
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function ShareReportLink({ shareId }: { shareId: string }) {
  return (
    <a
      className="share-report"
      href={shareReportHref(shareId, PRIVACY_CONTACT.email)}
      rel="noreferrer"
    >
      Report
    </a>
  );
}
