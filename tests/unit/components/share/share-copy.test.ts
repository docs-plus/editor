/**
 * P4.3: what the `/s/` page says and links to. Analytics never runs there,
 * the Report link never carries the secret, and every connection state has
 * plain copy.
 */
import { describe, expect, it } from "bun:test";

import {
  shareReportFallbackProps,
  shareReportHref,
} from "@/components/share/share-report";
import {
  SHARE_ENDED_COPY,
  SHARE_PAUSED_COPY,
  SHARE_REFUSED_COPY,
  SHARE_SERVER_BUSY_COPY,
  shareStatusCopy,
} from "@/components/share/share-view";
import { isAnalyticsExcludedPath } from "@/lib/analytics-config";
import { SHARE_END_REASONS } from "@/lib/sharing/share-reasons";
import { SHARE_REPORT_REASONS } from "@/lib/sharing/share-report-reasons";

const ID = "7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";

describe("analytics on /s/", () => {
  it("is excluded on share pages only", () => {
    expect(isAnalyticsExcludedPath(`/s/${ID}`)).toBe(true);
    expect(isAnalyticsExcludedPath("/s")).toBe(true);
    expect(isAnalyticsExcludedPath("/")).toBe(false);
    expect(isAnalyticsExcludedPath("/settings")).toBe(false);
    expect(isAnalyticsExcludedPath(null)).toBe(false);
  });
});

describe("Report email fallback", () => {
  it("emails the operator the share id and the reasons, never a secret", () => {
    const href = shareReportHref(ID, "abuse@example.test");
    expect(href.startsWith("mailto:abuse@example.test?")).toBe(true);
    const body = decodeURIComponent(href.split("body=")[1]);
    expect(body).toContain(ID);
    for (const reason of SHARE_REPORT_REASONS)
      expect(body).toContain(reason.label);
    expect(href).not.toContain("#");
  });

  it("points at the privacy page's contact when no address is set", () => {
    expect(shareReportHref(ID, "")).toBe("/privacy");
  });

  it("opens the privacy page in a new tab, so the live view keeps its link", () => {
    expect(shareReportFallbackProps(ID, "")).toEqual({
      href: "/privacy",
      target: "_blank",
      rel: "noreferrer noopener",
    });
    expect(shareReportFallbackProps(ID, "a@b.test")).not.toHaveProperty(
      "target",
    );
  });
});

describe("share status copy", () => {
  it("has a sentence for every end reason", () => {
    for (const reason of SHARE_END_REASONS) {
      expect(SHARE_ENDED_COPY[reason].length).toBeGreaterThan(10);
      expect(shareStatusCopy({ kind: "ended", reason }, "edit")).toBe(
        SHARE_ENDED_COPY[reason],
      );
    }
  });

  it("is quiet when live, and says so when editing was turned off", () => {
    expect(
      shareStatusCopy({ kind: "live", readOnly: false }, "edit"),
    ).toBeNull();
    expect(
      shareStatusCopy({ kind: "live", readOnly: true }, "view"),
    ).toBeNull();
    expect(shareStatusCopy({ kind: "live", readOnly: true }, "edit")).toContain(
      "turned off",
    );
    expect(
      shareStatusCopy(
        { kind: "retrying", reason: "share_unavailable", retryInMs: 2000 },
        "edit",
      ),
    ).toContain("Trying again");
  });

  it("says why syncing stopped for good on a refusal the server would repeat", () => {
    for (const reason of ["document_too_large", "schema_rejected"])
      expect(shareStatusCopy({ kind: "refused", reason }, "edit")).toBe(
        SHARE_REFUSED_COPY[reason],
      );
    expect(shareStatusCopy({ kind: "refused", reason: "new" }, "edit")).toBe(
      SHARE_REFUSED_COPY.other,
    );
  });

  it("says syncing is paused after a comment refusal's retries", () => {
    expect(
      shareStatusCopy(
        { kind: "paused", reason: "comments_unresolved" },
        "edit",
      ),
    ).toBe(SHARE_PAUSED_COPY);
  });

  it("says the server is busy while over its memory budget", () => {
    expect(
      shareStatusCopy(
        { kind: "retrying", reason: "server_busy", retryInMs: 2000 },
        "edit",
      ),
    ).toBe(SHARE_SERVER_BUSY_COPY.retrying);
    expect(
      shareStatusCopy({ kind: "paused", reason: "server_busy" }, "edit"),
    ).toBe(SHARE_SERVER_BUSY_COPY.paused);
  });
});
