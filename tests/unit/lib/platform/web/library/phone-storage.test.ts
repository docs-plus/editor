import { describe, expect, it } from "bun:test";

import {
  CANT_SAVE_PHONE_LINE,
  deviceName,
  HOME_SCREEN_DELETION_VERIFIED,
  INSTALL_STEPS,
  inAppBrowserCopy,
  iosBrowserName,
  iosFirstRunCopy,
  isInAppBrowser,
  phonePlatform,
  phoneStorageCard,
  showAndroidInstall,
  showIosFirstRunCard,
} from "@/lib/platform/web/library/phone-storage";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const PIXEL =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const INSTAGRAM_IOS = `${IPHONE} Instagram 350.0.0.0.0 (iPhone15,2; iOS 26_0)`;
const FACEBOOK_ANDROID = `${PIXEL} [FB_IAB/FB4A;FBAV/480.0.0.0;]`;
const GOOGLE_APP_IOS = `${IPHONE} GSA/350.0.0`;

describe("phone storage and install (phones and tablets §3, M23)", () => {
  it("knows iOS, iPadOS (even with a Mac user agent) and Android", () => {
    expect(phonePlatform({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe("ios");
    expect(phonePlatform({ userAgent: IPAD_DESKTOP, maxTouchPoints: 5 })).toBe(
      "ipados",
    );
    // A Mac without touch is not a phone or tablet.
    expect(
      phonePlatform({ userAgent: IPAD_DESKTOP, maxTouchPoints: 0 }),
    ).toBeNull();
    expect(phonePlatform({ userAgent: PIXEL, maxTouchPoints: 5 })).toBe(
      "android",
    );
    expect(deviceName("ios")).toBe("iPhone");
    expect(deviceName("ipados")).toBe("iPad");
    expect(deviceName("android")).toBe("phone");
  });

  it("spots other apps' browsers for copy only", () => {
    expect(isInAppBrowser(INSTAGRAM_IOS)).toBe(true);
    expect(isInAppBrowser(FACEBOOK_ANDROID)).toBe(true);
    expect(isInAppBrowser(GOOGLE_APP_IOS)).toBe(true);
    expect(isInAppBrowser(IPHONE)).toBe(false);
    expect(isInAppBrowser(PIXEL)).toBe(false);
    expect(
      inAppBrowserCopy({ userAgent: INSTAGRAM_IOS, platform: "ios" }),
    ).toContain("Open this page in Safari");
    expect(
      inAppBrowserCopy({ userAgent: FACEBOOK_ANDROID, platform: "android" }),
    ).toContain("Open this page in Chrome");
    expect(inAppBrowserCopy({ userAgent: IPHONE, platform: "ios" })).toBeNull();
  });

  it("shows the iOS first-run card only in an empty Safari tab, once", () => {
    const base = {
      platform: "ios" as const,
      standalone: false,
      empty: true,
      removed: false,
      dismissed: false,
    };
    expect(showIosFirstRunCard(base)).toBe(true);
    expect(showIosFirstRunCard({ ...base, platform: "ipados" })).toBe(true);
    expect(showIosFirstRunCard({ ...base, standalone: true })).toBe(false);
    expect(showIosFirstRunCard({ ...base, empty: false })).toBe(false);
    expect(showIosFirstRunCard({ ...base, removed: true })).toBe(false);
    expect(showIosFirstRunCard({ ...base, dismissed: true })).toBe(false);
    expect(showIosFirstRunCard({ ...base, platform: "android" })).toBe(false);
    expect(showIosFirstRunCard({ ...base, platform: null })).toBe(false);
    expect(iosFirstRunCopy("ipados").title).toBe(
      "Keep your documents safe on this iPad",
    );
  });

  it("names Safari and the device on the iPhone storage card", () => {
    const tab = phoneStorageCard({ platform: "ios", standalone: false });
    expect(tab?.lines[0]).toStartWith("Stored only in Safari on this iPhone.");
    expect(tab?.actions).toEqual(["export_all", "how_to_install"]);
    const app = phoneStorageCard({ platform: "ipados", standalone: true });
    expect(app?.actions).toEqual(["export_all"]);
    // The deletion sentence waits for M18 (v8 review).
    expect(HOME_SCREEN_DELETION_VERIFIED).toBe(false);
    expect(app?.lines).toEqual([
      "Stored only in this app on this iPad. Keep a backup.",
    ]);
    // Android and everything else keep the web library's card.
    expect(phoneStorageCard({ platform: "android", standalone: false })).toBe(
      null,
    );
    expect(phoneStorageCard({ platform: null, standalone: false })).toBe(null);
  });

  it("offers Install on Android only with a prompt and a document", () => {
    const base = {
      platform: "android" as const,
      promptAvailable: true,
      documentCount: 1,
    };
    expect(showAndroidInstall(base)).toBe(true);
    expect(showAndroidInstall({ ...base, documentCount: 0 })).toBe(false);
    expect(showAndroidInstall({ ...base, promptAvailable: false })).toBe(false);
    expect(showAndroidInstall({ ...base, platform: "ios" })).toBe(false);
    expect(CANT_SAVE_PHONE_LINE).toContain("Stay in this tab");
  });

  it("names the iOS browser: Chrome, Firefox and Edge aren't Safari", () => {
    const chrome = IPHONE.replace(
      "Version/26.0 Mobile/15E148 Safari/604.1",
      "CriOS/140.0.0.0 Mobile/15E148 Safari/604.1",
    );
    const firefox = IPHONE.replace("Version/26.0", "FxiOS/140.0");
    const edge = IPHONE.replace("Version/26.0", "EdgiOS/140.0");
    expect(iosBrowserName(IPHONE)).toBe("Safari");
    expect(iosBrowserName(chrome)).toBe("Chrome");
    expect(iosBrowserName(firefox)).toBe("Firefox");
    expect(iosBrowserName(edge)).toBe("Edge");
    expect(iosBrowserName("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15")).toBe(
      "this browser",
    );
    const card = iosFirstRunCopy("ios", "Chrome");
    expect(card.lines[0]).toStartWith("Chrome can delete documents");
    expect(card.lines[0]).not.toContain("Safari");
    expect(card.dismiss).toBe("Use in Chrome for now");
    expect(iosFirstRunCopy("ios", "this browser").lines[0]).toStartWith(
      "This browser can delete",
    );
    expect(INSTALL_STEPS.steps("this browser")[0]).toBe(
      "Tap Share in the browser's toolbar.",
    );
    expect(
      phoneStorageCard({
        platform: "ios",
        standalone: false,
        browser: "Firefox",
      })?.lines[0],
    ).toStartWith("Stored only in Firefox on this iPhone. Firefox deletes it");
  });
});
