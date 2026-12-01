/**
 * Storage and install on phones (phones and tablets design §3.2, §3.3, §7,
 * PR M23): which phone the library runs on, whether it is in another app's
 * browser, and the phone copy. Pure: the browser facts come in as
 * arguments, so every state is unit-tested.
 *
 * The **platform** (iOS, iPadOS, Android) gates OS capabilities only (the
 * install steps, the Android install row), never layout (PT-D2). The
 * in-app browser heuristic changes copy only, never what is possible.
 */
import type { StateAction, StateCopy } from "./storage-states";

export type PhonePlatform = "ios" | "ipados" | "android";

/** The browser facts the platform reads. */
export type PlatformInput = {
  userAgent: string;
  /** `navigator.maxTouchPoints`: iPadOS reports a Mac user agent with touch. */
  maxTouchPoints: number;
};

export function phonePlatform({
  userAgent,
  maxTouchPoints,
}: PlatformInput): PhonePlatform | null {
  if (/\b(iPhone|iPod)\b/.test(userAgent)) return "ios";
  if (/\biPad\b/.test(userAgent)) return "ipados";
  if (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1) return "ipados";
  if (/\bAndroid\b/.test(userAgent)) return "android";
  return null;
}

/** "iPhone" or "iPad" where the platform says so, else "phone". */
export function deviceName(platform: PhonePlatform | null): string {
  if (platform === "ios") return "iPhone";
  if (platform === "ipados") return "iPad";
  return "phone";
}

/**
 * Other apps' browsers (Facebook, Instagram, LINE, the Google app, …),
 * from their user agent tokens. A heuristic for copy only; M18 lists the
 * five most common hosts' user agents on real devices.
 */
const IN_APP_TOKENS =
  /\b(FBAN|FBAV|FB_IAB|Instagram|Line\/|GSA\/|LinkedInApp|Snapchat|musical_ly|BytedanceWebview|Twitter)/;

export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP_TOKENS.test(userAgent);
}

// ---------------------------------------------------------------------------
// iOS first run (§3.2, §7)

/** When the iOS first-run choice card shows above [New document]. */
export function showIosFirstRunCard(input: {
  platform: PhonePlatform | null;
  standalone: boolean;
  /** The library holds nothing (documents or Trash). */
  empty: boolean;
  /** The browser cleared a library this one held (Library removed shows). */
  removed: boolean;
  /** [Use in Safari for now] was chosen in this library. */
  dismissed: boolean;
}): boolean {
  return (
    (input.platform === "ios" || input.platform === "ipados") &&
    !input.standalone &&
    input.empty &&
    !input.removed &&
    !input.dismissed
  );
}

export function iosFirstRunCopy(platform: PhonePlatform | null): StateCopy {
  return {
    title: `Keep your documents safe on this ${deviceName(platform)}`,
    lines: [
      "Safari can delete documents stored in a tab after 7 days without a visit. Added to your Home Screen, My documents gets its own storage that Safari doesn't clear. Do this first: the Home Screen app starts with its own empty library.",
    ],
    actions: ["how_to_install"],
  };
}

/** The install steps sheet (iOS and iPadOS). */
export const INSTALL_STEPS = {
  title: "Add My documents to your Home Screen",
  /** First, when this Safari library already holds documents (§3.2). */
  hasDocuments:
    "The Home Screen app starts with an empty library. Export your documents here first, then import them in the app.",
  steps: [
    "Tap Share in Safari's toolbar.",
    "Tap Add to Home Screen.",
    "Keep Open as Web App on, then tap Add.",
  ],
  after: "Then open My documents from your Home Screen.",
} as const;

// ---------------------------------------------------------------------------
// The storage card on phones (§3.3)

/**
 * The deletion sentence for the Home Screen app card ships only after M18
 * verifies it on iOS 26 (v8 review). Flip with that PR.
 */
export const HOME_SCREEN_DELETION_VERIFIED = false;

/**
 * The phone card's copy where it replaces the web library's, or null where
 * the web library's card stands (Android, and every non-phone).
 */
export function phoneStorageCard(input: {
  platform: PhonePlatform | null;
  standalone: boolean;
}): StateCopy | null {
  const { platform, standalone } = input;
  if (platform !== "ios" && platform !== "ipados") return null;
  const device = deviceName(platform);
  if (!standalone) {
    return {
      lines: [
        `Stored only in Safari on this ${device}. Safari deletes it if you don't open My documents for 7 days of browsing. Keep a backup, or use the Home Screen app.`,
      ],
      actions: ["export_all", "how_to_install"],
    };
  }
  return {
    lines: [
      HOME_SCREEN_DELETION_VERIFIED
        ? `Stored only in this app on this ${device}. Deleting the app from your Home Screen deletes these documents. Keep a backup.`
        : `Stored only in this app on this ${device}. Keep a backup.`,
    ],
    actions: ["export_all"],
  };
}

/** The labels the card's phone actions use. */
export const PHONE_ACTION_LABELS: Partial<Record<StateAction, string>> = {
  how_to_install: "How to add to Home Screen",
};

// ---------------------------------------------------------------------------
// Android install (§3.2)

/** The storage card's install row: Android, a captured prompt, a document. */
export function showAndroidInstall(input: {
  platform: PhonePlatform | null;
  promptAvailable: boolean;
  documentCount: number;
}): boolean {
  return (
    input.platform === "android" &&
    input.promptAvailable &&
    input.documentCount > 0
  );
}

export const ANDROID_INSTALL_COPY =
  "Install My documents to open it like an app. Your documents stay in this browser either way.";

/** After `appinstalled`, when `persist()` said yes. */
export const PERSISTED_AFTER_INSTALL =
  "This browser has agreed to keep your documents.";

// ---------------------------------------------------------------------------
// Banners

/** The in-app browser banner (`status`), or null outside one. */
export function inAppBrowserCopy(input: {
  userAgent: string;
  platform: PhonePlatform | null;
}): string | null {
  if (!isInAppBrowser(input.userAgent)) return null;
  const browser = input.platform === "android" ? "Chrome" : "Safari";
  return `You're in another app's browser. Documents saved here may not stay. Open this page in ${browser} to keep them.`;
}

/** Added to Can't save on a phone (§3.3): no exit guard works there. */
export const CANT_SAVE_PHONE_LINE =
  "Stay in this tab until it says Saved. Phones can close background tabs without warning.";
