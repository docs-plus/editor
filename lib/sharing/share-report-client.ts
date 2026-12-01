import type { ShareReportReason } from "@/lib/sharing/share-report-reasons";

/**
 * Sends an abuse report to the share server (`POST /api/shares/:id/report`,
 * P4.2e) from the `/s/` page: no credentials, no referrer, no token. The
 * server answers `202` for every well-formed report, so `sent` says only
 * that the server took it.
 */
export type ShareReportOutcome =
  | "sent"
  /** The reader's network sent too many reports; try later. */
  | "rate_limited"
  /** Unreachable, sharing off (404) or any other answer: offer email. */
  | "failed";

export type ShareReportInput = {
  reason: ShareReportReason;
  contact?: string;
  threadId?: string;
};

export function shareReportBody(input: ShareReportInput): string {
  const contact = input.contact?.trim();
  return JSON.stringify({
    reason: input.reason,
    ...(contact ? { contact } : {}),
    ...(input.threadId ? { thread_id: input.threadId } : {}),
  });
}

export async function sendShareReport(
  origin: string,
  shareId: string,
  input: ShareReportInput,
  fetchFn: typeof fetch = fetch,
): Promise<ShareReportOutcome> {
  try {
    const response = await fetchFn(
      `${origin}/api/shares/${encodeURIComponent(shareId)}/report`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: shareReportBody(input),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
      },
    );
    if (response.status === 202) return "sent";
    if (response.status === 429) return "rate_limited";
    return "failed";
  } catch {
    return "failed";
  }
}
