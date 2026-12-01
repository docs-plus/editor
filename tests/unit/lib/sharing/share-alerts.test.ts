/**
 * P4.2e: hourly operator alerts. One alert per hour when any count reaches
 * its threshold, listing counts only; a threshold of 0 turns an alert off;
 * the webhook is https (or a local relay) and never blocks or throws.
 */
import { afterEach, describe, expect, it, vi } from "bun:test";

import {
  alertNextSteps,
  createAlertSender,
  createShareAlerts,
  parseAlertWebhookUrl,
  type ShareAlert,
} from "@/lib/sharing/share-alerts";

const THRESHOLDS = {
  shares_created: 3,
  failed_tokens: 10,
  bans: 0,
  reports: 1,
  disk_low: 1,
  disk_check_failed: 1,
  asset_bytes_uploaded: 1000,
  quota_refusals: 0,
  blocked_hash_hits: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createShareAlerts", () => {
  it("sends one alert when a count crosses, with every count of the hour", () => {
    let clock = Date.UTC(2026, 11, 1, 10);
    const sent: ShareAlert[] = [];
    const alerts = createShareAlerts({
      thresholds: THRESHOLDS,
      send: (alert) => sent.push(alert),
      now: () => clock,
    });
    alerts.count("shares_created", 2);
    alerts.count("failed_tokens", 4);
    clock += 60 * 60 * 1000;
    expect(alerts.flush()).toBeNull();
    expect(sent).toEqual([]);

    alerts.count("reports");
    alerts.count("shares_created", 3);
    alerts.count("bans", 50);
    clock += 60 * 60 * 1000;
    const alert = alerts.flush();
    expect(sent).toEqual([alert as ShareAlert]);
    expect(alert).toMatchObject({
      type: "tinydocy_share_alert",
      counts: {
        shares_created: 3,
        failed_tokens: 0,
        bans: 50,
        reports: 1,
        disk_low: 0,
        asset_bytes_uploaded: 0,
      },
      // Bans have threshold 0: counted, never alerted.
      over: ["shares_created", "reports"],
      window_start: "2026-12-01T11:00:00.000Z",
      window_end: "2026-12-01T12:00:00.000Z",
    });
    expect(alert?.text).toContain("reports 1");
    expect(alert?.text).toContain("share-admin.ts list-reports");
    expect(alert?.text).not.toContain("share-admin.ts assets");
    // The next hour starts from zero.
    expect(alerts.flush()).toBeNull();
  });
});

describe("alertNextSteps", () => {
  it("names share-admin assets for image alerts and list-reports for reports, once each", () => {
    const images = alertNextSteps(["blocked_hash_hits", "quota_refusals"]);
    expect(images).toContain("share-admin.ts assets <share-id>");
    expect(images).toContain("share_asset_blocked");
    expect(images).not.toContain("list-reports");
    expect(alertNextSteps(["reports", "reports"])).toBe(
      "Run `bun scripts/share-admin.ts list-reports` on the server.",
    );
  });
});

describe("parseAlertWebhookUrl", () => {
  it("takes https and a local relay only", () => {
    expect(parseAlertWebhookUrl("https://hooks.example/abc")?.href).toBe(
      "https://hooks.example/abc",
    );
    expect(parseAlertWebhookUrl("http://127.0.0.1:8025/mail")?.port).toBe(
      "8025",
    );
    for (const bad of [
      undefined,
      "",
      "http://hooks.example/abc",
      "https://user:pass@hooks.example/",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(parseAlertWebhookUrl(bad)).toBeNull();
    }
  });
});

describe("createAlertSender", () => {
  const ALERT: ShareAlert = {
    type: "tinydocy_share_alert",
    window_start: "a",
    window_end: "b",
    counts: {
      shares_created: 0,
      failed_tokens: 0,
      bans: 0,
      reports: 2,
      disk_low: 0,
      disk_check_failed: 0,
      asset_bytes_uploaded: 0,
      quota_refusals: 0,
      blocked_hash_hits: 0,
    },
    over: ["reports"],
    text: "TinyDocy share alert: reports 2",
  };

  it("logs one line, and posts the alert without following redirects", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: string) => {
      lines.push(line);
    });
    const calls: [URL, RequestInit][] = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    createAlertSender(new URL("https://hooks.example/x"), fetchFn)(ALERT);
    await Bun.sleep(0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      type: "alert",
      over: ["reports"],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][1].redirect).toBe("error");
    expect(JSON.parse(String(calls[0][1].body))).toEqual(ALERT);
  });

  it("never throws when the webhook fails", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: string) => {
      lines.push(line);
    });
    const fetchFn = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect(() =>
      createAlertSender(new URL("https://hooks.example/x"), fetchFn)(ALERT),
    ).not.toThrow();
    await Bun.sleep(0);
    expect(lines.at(-1)).toContain("share_alert_webhook_failed");
  });
});
