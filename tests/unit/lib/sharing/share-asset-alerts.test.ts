/**
 * P4.4d-1b: the hourly asset alert counts (image store design §4.7). Each
 * hour logs its counts; a count at or over its threshold also logs an
 * alert; 0 never alerts; the next hour starts from zero. Counts only.
 */
import { describe, expect, it } from "bun:test";

import { createAssetAlerts } from "@/lib/sharing/share-asset-alerts";

function alerts(
  thresholds = { uploadedBytes: 100, quotaRefusals: 2, blockedHits: 0 },
) {
  const logged: { event: string; fields: Record<string, unknown> }[] = [];
  return {
    logged,
    counts: createAssetAlerts(thresholds, (event, fields) =>
      logged.push({ event, fields }),
    ),
  };
}

describe("createAssetAlerts", () => {
  it("logs each hour's counts and alerts only at a threshold", () => {
    const { counts, logged } = alerts();
    counts.uploaded(60);
    counts.uploaded(50);
    counts.quotaRefused();
    counts.blockedHit();
    expect(counts.flush()).toEqual(["uploadedBytes"]);
    expect(logged).toEqual([
      {
        event: "share_asset_hourly",
        fields: { uploadedBytes: 110, quotaRefusals: 1, blockedHits: 1 },
      },
      {
        event: "share_asset_alert",
        fields: { count: "uploadedBytes", value: 110, threshold: 100 },
      },
    ]);
  });

  it("starts each hour from zero", () => {
    const { counts } = alerts();
    counts.quotaRefused();
    counts.quotaRefused();
    expect(counts.flush()).toEqual(["quotaRefusals"]);
    expect(counts.counts()).toEqual({
      uploadedBytes: 0,
      quotaRefusals: 0,
      blockedHits: 0,
    });
    expect(counts.flush()).toEqual([]);
  });
});
