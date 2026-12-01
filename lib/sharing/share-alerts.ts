/**
 * Operator alerts for the share server (plan §6 "Alerts", P4.2e): hourly
 * counts that, when any crosses its threshold, send one alert listing every
 * count of that hour. Counts only: no share ids, addresses or contacts
 * leave the process, so the alert channel never holds personal data.
 *
 * Every alert is written to the log as one `{"type":"alert"}` line. With
 * `SHARE_ALERT_WEBHOOK_URL` set it is also POSTed there as JSON (with a
 * `text` summary that chat and mail-relay webhooks show as is).
 */
export const SHARE_ALERT_METRICS = [
  "shares_created",
  "failed_tokens",
  "bans",
  "reports",
  /** Disk watch checks that found the volume below its warning level. */
  "disk_low",
  /** Disk watch checks that failed (the watch then keeps its last state). */
  "disk_check_failed",
  /** S-A2: asset bytes linked to shares, uploads refused for quota, 451s. */
  "asset_bytes_uploaded",
  "quota_refusals",
  "blocked_hash_hits",
] as const;

export type ShareAlertMetric = (typeof SHARE_ALERT_METRICS)[number];

/** A threshold of 0 turns that metric's alert off (it is still counted). */
export type ShareAlertThresholds = Record<ShareAlertMetric, number>;

export type ShareAlert = {
  type: "tinydocy_share_alert";
  window_start: string;
  window_end: string;
  counts: Record<ShareAlertMetric, number>;
  /** Metrics at or over their threshold this hour. */
  over: ShareAlertMetric[];
  text: string;
};

/** What the operator runs for each alert, in the takedown runbook's words. */
const NEXT_STEP: Record<ShareAlertMetric, string> = {
  shares_created: "Check the Hocus log for share_created lines.",
  failed_tokens:
    "Check the Hocus log for ws_guardrail_rejected lines with reason share_unavailable.",
  bans: "Check the Hocus log for ws_throttle_ban lines.",
  reports: "Run `bun scripts/share-admin.ts list-reports` on the server.",
  disk_low:
    "Free space on the database's volume: check the Hocus log for share_disk_low lines.",
  disk_check_failed: "Check the Hocus log for share_disk_check_failed lines.",
  asset_bytes_uploaded:
    "Find the shares in the Hocus log's share_asset_stored lines, then run `bun scripts/share-admin.ts assets <share-id>` on the server.",
  quota_refusals:
    "Find the shares in the Hocus log's share_asset_quota lines, then run `bun scripts/share-admin.ts assets <share-id>` on the server.",
  blocked_hash_hits:
    "Find the shares in the Hocus log's share_asset_blocked lines, then run `bun scripts/share-admin.ts assets <share-id>` on the server.",
};

/** The distinct next steps for the metrics over their thresholds. */
export function alertNextSteps(over: readonly ShareAlertMetric[]): string {
  return [...new Set(over.map((metric) => NEXT_STEP[metric]))].join(" ");
}

export type ShareAlerts = {
  count(metric: ShareAlertMetric, amount?: number): void;
  /** Ends the hour: sends an alert if any count crossed, then resets. */
  flush(): ShareAlert | null;
  start(): void;
  stop(): void;
};

export type ShareAlertOptions = {
  thresholds: ShareAlertThresholds;
  send: (alert: ShareAlert) => void;
  intervalMs?: number;
  now?: () => number;
};

const HOUR_MS = 60 * 60 * 1000;

function zeroCounts(): Record<ShareAlertMetric, number> {
  return Object.fromEntries(
    SHARE_ALERT_METRICS.map((metric) => [metric, 0]),
  ) as Record<ShareAlertMetric, number>;
}

export function createShareAlerts(options: ShareAlertOptions): ShareAlerts {
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? HOUR_MS;
  let counts = zeroCounts();
  let windowStart = now();
  let timer: ReturnType<typeof setInterval> | null = null;

  function flush(): ShareAlert | null {
    const end = now();
    const over = SHARE_ALERT_METRICS.filter((metric) => {
      const threshold = options.thresholds[metric];
      return threshold > 0 && counts[metric] >= threshold;
    });
    const snapshot = counts;
    const start = windowStart;
    counts = zeroCounts();
    windowStart = end;
    if (over.length === 0) return null;
    const alert: ShareAlert = {
      type: "tinydocy_share_alert",
      window_start: new Date(start).toISOString(),
      window_end: new Date(end).toISOString(),
      counts: snapshot,
      over,
      text: `TinyDocy share alert: ${over
        .map((metric) => `${metric} ${snapshot[metric]}`)
        .join(", ")} in the last hour. ${alertNextSteps(over)}`,
    };
    options.send(alert);
    return alert;
  }

  return {
    count(metric, amount = 1) {
      counts[metric] += amount;
    },
    flush,
    start() {
      if (timer) return;
      timer = setInterval(flush, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

const WEBHOOK_TIMEOUT_MS = 5_000;

/**
 * The webhook URL, or null when unset or unusable: https only, except
 * `http://localhost` and `127.0.0.1` for a relay on the same host.
 */
export function parseAlertWebhookUrl(raw: string | undefined): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url;
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return url.protocol === "http:" && local ? url : null;
}

/**
 * The default sender: one log line, then the webhook if set. Never throws
 * and never blocks: a failed POST is logged and dropped (the log line is
 * the record).
 */
export function createAlertSender(
  webhook: URL | null,
  fetchFn: typeof fetch = fetch,
): (alert: ShareAlert) => void {
  return (alert) => {
    console.warn(JSON.stringify({ ...alert, type: "alert" }));
    if (!webhook) return;
    void fetchFn(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alert),
      redirect: "error",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    })
      .then((response) => {
        if (!response.ok) {
          console.warn(
            JSON.stringify({
              type: "alert",
              event: "share_alert_webhook_failed",
              status: response.status,
            }),
          );
        }
      })
      .catch(() => {
        console.warn(
          JSON.stringify({
            type: "alert",
            event: "share_alert_webhook_failed",
            status: 0,
          }),
        );
      });
  };
}
