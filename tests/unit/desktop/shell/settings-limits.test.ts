/**
 * #216 review: the Settings channels are the Settings window's, a document
 * window may only hand main its theme, and each is rate-limited per
 * window.
 */
import { describe, expect, test } from "bun:test";

import { SettingsLimits } from "@/desktop/main/settings-limits";
import { senderMayCall } from "@/desktop/shared/ipc-contract";

describe("who may call", () => {
  test("backups and About are the Settings window's only", () => {
    for (const channel of [
      "backup.status",
      "backup.now",
      "backup.showSnapshots",
      "app.about",
      "app.whatsNew",
    ]) {
      expect(senderMayCall("settings", channel, {})).toBe(true);
      expect(senderMayCall("document", channel, {})).toBe(false);
    }
  });

  test("a document window may set the appearance only", () => {
    expect(senderMayCall("document", "prefs.set", { appearance: "dark" })).toBe(
      true,
    );
    expect(senderMayCall("document", "prefs.set", { zoom: 200 })).toBe(false);
    expect(
      senderMayCall("document", "prefs.set", {
        appearance: "dark",
        settingsPane: "about",
      }),
    ).toBe(false);
    expect(senderMayCall("settings", "prefs.set", { zoom: 200 })).toBe(true);
    expect(senderMayCall("document", "prefs.get", {})).toBe(true);
    expect(senderMayCall("document", "settings.open", {})).toBe(true);
  });

  test("the Settings window gets no document channel", () => {
    expect(senderMayCall("settings", "doc.open", {})).toBe(false);
    expect(senderMayCall("settings", "index.sidebar", {})).toBe(false);
    expect(senderMayCall("document", "doc.open", {})).toBe(true);
  });
});

describe("SettingsLimits", () => {
  test("Back up now: 3 a minute per window", () => {
    let now = 0;
    const limits = new SettingsLimits(() => now);
    for (let i = 0; i < 3; i++)
      expect(limits.allow(1, "backup.now")).toBe(true);
    expect(limits.allow(1, "backup.now")).toBe(false);
    expect(limits.allow(2, "backup.now")).toBe(true);
    now += 60_000;
    expect(limits.allow(1, "backup.now")).toBe(true);
  });

  test("prefs.set: plenty for clicks, not for a loop", () => {
    const limits = new SettingsLimits(() => 0);
    let allowed = 0;
    for (let i = 0; i < 100; i++) if (limits.allow(1, "prefs.set")) allowed++;
    expect(allowed).toBe(20);
  });

  test("other channels pass", () => {
    const limits = new SettingsLimits(() => 0);
    for (let i = 0; i < 100; i++)
      expect(limits.allow(1, "doc.append")).toBe(true);
  });
});

describe("onboarding channels (OB1 review)", () => {
  test("are rate-limited per window", () => {
    let now = 0;
    const limits = new SettingsLimits(() => now);
    for (const [channel, limit] of [
      ["onboarding.state", 5],
      ["onboarding.done", 5],
      ["onboarding.whatsNewShown", 3],
      ["onboarding.openWhatsNew", 3],
    ] as const) {
      for (let i = 0; i < limit; i++)
        expect(limits.allow(1, channel)).toBe(true);
      expect(limits.allow(1, channel)).toBe(false);
      // Another window has its own budget.
      expect(limits.allow(2, channel)).toBe(true);
    }
    now += 10_001;
    expect(limits.allow(1, "onboarding.state")).toBe(true);
  });
});
