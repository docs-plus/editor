/**
 * Sharing copy in My documents (W10, web library §8.3): desktop's chip
 * said for a browser, the consent lines, and Stop a link with a key's
 * answers.
 */
import { describe, expect, test } from "bun:test";

import { present } from "@/components/desktop/status-chip/present";
import {
  consentCopy,
  MANAGE_FOOTER,
  ONLY_KEY_LINE,
  SAFARI_LINE,
  STOP_WITH_KEY_COPY,
  stopWithKeyOutcome,
  webActionLabel,
  webChip,
} from "@/components/library-web/share/share-copy";
import type { WebConsentDetails } from "@/lib/platform/web/library/web-share-host";
import { HEALTHY, LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";

const details = (over: Partial<WebConsentDetails> = {}): WebConsentDetails => ({
  title: "Q4 plan",
  docBytes: 1_200_000,
  imageBytes: 0,
  maxDocBytes: 2_097_152,
  comments: 0,
  needsName: false,
  name: "",
  protection: "plain_text",
  images: null,
  localImages: 0,
  ...over,
});

const chip = (sync: SyncState) =>
  webChip(
    present({ sync, readOnly: null, health: HEALTHY, title: "Q4" }),
    sync,
  );

describe("consent copy", () => {
  test("always says this browser holds the only key (§8.3)", () => {
    const copy = consentCopy(details(), false);
    expect(copy.title).toBe("Share “Q4 plan” live?");
    expect(copy.cautions).toEqual([ONLY_KEY_LINE]);
    expect(copy.size).toBe("Uploads 1.2 MB.");
    expect(copy.blocked).toBe(false);
    expect(copy.points.join(" ")).toContain("treat the link like a password");
  });

  test("adds Safari's 7-day line in a Safari tab, and the images that stay", () => {
    const copy = consentCopy(details({ localImages: 3 }), true);
    expect(copy.cautions[1]).toBe(SAFARI_LINE);
    expect(copy.cautions[2]).toBe(
      "3 images stay in this browser. People with the link see a placeholder instead.",
    );
    expect(consentCopy(details({ localImages: 1 }), false).cautions[1]).toMatch(
      /^1 image stays/,
    );
  });

  test("over the server's cap: Share is blocked, with the sizes", () => {
    const copy = consentCopy(details({ docBytes: 3_000_000 }), false);
    expect(copy.blocked).toBe(true);
    expect(copy.size).toContain("3 MB of 2.1 MB");
  });
});

describe("the chip, said for a browser", () => {
  test("Local names this browser, never a computer or backups", () => {
    const view = chip(LOCAL);
    expect(view.popover).toBe(
      "Only in this browser on this device. Not shared.",
    );
    expect(view.actions).toEqual(["share"]);
  });

  test("drops what the web can't do (Report, Comments, a Local copy)", () => {
    expect(
      chip({ kind: "live", connection: "online" } as SyncState).actions,
    ).toEqual(["copy_link", "manage_sharing"]);
    expect(chip({ kind: "view_only" } as SyncState).actions).toEqual([]);
    expect(
      chip({ kind: "paused", reason: "comments_full" } as SyncState).popover,
    ).toContain("in this browser");
  });

  test("an out-of-date page reloads instead of updating an app", () => {
    const view = chip({ kind: "paused", reason: "update_needed" } as SyncState);
    expect(view.popover).toContain("Reload");
    expect(view.actions).toEqual(["update"]);
    expect(webActionLabel("update", "Update")).toBe("Reload");
    expect(webActionLabel("copy_link", "Copy link")).toBe("Copy link");
  });

  test("Ended keeps desktop's words and actions", () => {
    const view = chip({ kind: "ended", reason: "stopped" } as SyncState);
    expect(view.word).toBe("Ended");
    expect(view.actions).toEqual(["keep_as_local", "share_again"]);
  });

  test("Manage sharing's footer is §8.3's", () => {
    expect(MANAGE_FOOTER).toBe(
      "Stopping this link works only from this browser.",
    );
  });
});

describe("Stop a link with a key", () => {
  test("each answer has its words", () => {
    expect(stopWithKeyOutcome({ ok: true, value: "stopped" })).toBe("stopped");
    expect(stopWithKeyOutcome({ ok: true, value: "already_ended" })).toBe(
      "already_ended",
    );
    expect(stopWithKeyOutcome({ ok: false, error: "not_a_key" })).toBe(
      "not_a_key",
    );
    expect(
      stopWithKeyOutcome({ ok: false, error: { code: "not_found" } }),
    ).toBe("not_found");
    expect(stopWithKeyOutcome({ ok: false, error: { code: "captive" } })).toBe(
      "offline",
    );
    expect(
      stopWithKeyOutcome({ ok: false, error: { code: "rate_limited" } }),
    ).toBe("rate_limited");
    expect(
      stopWithKeyOutcome({ ok: false, error: { code: "server_error" } }),
    ).toBe("failed");
    for (const text of Object.values(STOP_WITH_KEY_COPY))
      expect(text.length).toBeGreaterThan(10);
  });
});
