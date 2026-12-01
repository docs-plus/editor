import { logAbuseEvent } from "@/lib/security/abuse-log";

/**
 * The asset alert counts (image store design §4.7; plan §6 "Alerts"):
 * asset bytes uploaded, uploads refused for quota, and blocked-hash hits,
 * counted per hour in the Hocus process. `flush` (hourly, with the share
 * server's upkeep) logs the hour's counts as `share_asset_hourly` and, for
 * each count at or over its threshold, `share_asset_alert`, then starts a
 * new hour. Counts only: no share ids, hashes or addresses.
 */
export type AssetAlertCounts = {
  uploadedBytes: number;
  quotaRefusals: number;
  blockedHits: number;
};

export type AssetAlertThresholds = {
  [key in keyof AssetAlertCounts]: number;
};

export type AssetAlerts = {
  uploaded(bytes: number): void;
  quotaRefused(): void;
  blockedHit(): void;
  /** The hour so far (tests and diagnostics). */
  counts(): AssetAlertCounts;
  /** Logs the hour and starts the next; returns the counts that alerted. */
  flush(): (keyof AssetAlertCounts)[];
};

const zero = (): AssetAlertCounts => ({
  uploadedBytes: 0,
  quotaRefusals: 0,
  blockedHits: 0,
});

export function createAssetAlerts(
  thresholds: AssetAlertThresholds,
  log: (event: string, fields: Record<string, number | string>) => void = (
    event,
    fields,
  ) => logAbuseEvent(event, fields),
): AssetAlerts {
  let hour = zero();
  return {
    uploaded: (bytes) => {
      hour.uploadedBytes += bytes;
    },
    quotaRefused: () => {
      hour.quotaRefusals += 1;
    },
    blockedHit: () => {
      hour.blockedHits += 1;
    },
    counts: () => ({ ...hour }),
    flush() {
      const counts = hour;
      hour = zero();
      log("share_asset_hourly", { ...counts });
      const alerted = (
        Object.keys(counts) as (keyof AssetAlertCounts)[]
      ).filter((key) => thresholds[key] > 0 && counts[key] >= thresholds[key]);
      for (const count of alerted)
        log("share_asset_alert", {
          count,
          value: counts[count],
          threshold: thresholds[count],
        });
      return alerted;
    },
  };
}
