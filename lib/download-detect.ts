/**
 * Which download a visitor most likely wants (brand design §4.2, OB4): the
 * page renders a neutral hero on the server and swaps to one primary
 * button after mount, from these signals. Pure, so tests cover every case.
 *
 * Order: `navigator.userAgentData.platform` where it exists (Chromium),
 * else the user-agent string. On a Mac, Chromium's high-entropy
 * `architecture` tells Apple Silicon from Intel; elsewhere Apple Silicon is
 * the default and the page always offers Intel under the button. Phones
 * and iPads (an Android UA, or a Mac UA with touch points) get the
 * browser-library note instead.
 */
export type DetectedDownload =
  | { kind: "mac"; arch: "arm64" | "x64"; archKnown: boolean }
  | { kind: "windows" }
  | { kind: "linux" }
  | { kind: "phone" }
  | { kind: "unknown" };

export interface DetectSignals {
  /** `navigator.userAgentData?.platform` ("macOS", "Windows", "Linux"…). */
  platform?: string | null;
  userAgent: string;
  maxTouchPoints: number;
  /** `getHighEntropyValues(["architecture"])`: "arm" or "x86". */
  architecture?: string | null;
}

export function detectDownload(signals: DetectSignals): DetectedDownload {
  const ua = signals.userAgent;
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return { kind: "phone" };
  const platform = signals.platform?.toLowerCase() ?? "";
  const mac = platform ? platform === "macos" : /Mac OS X|Macintosh/.test(ua);
  if (mac) {
    // iPadOS asks for desktop sites with a Mac UA; only it has touch.
    if (signals.maxTouchPoints > 1) return { kind: "phone" };
    if (signals.architecture === "x86")
      return { kind: "mac", arch: "x64", archKnown: true };
    return {
      kind: "mac",
      arch: "arm64",
      archKnown: signals.architecture === "arm",
    };
  }
  if (platform ? platform === "windows" : /Windows/.test(ua))
    return { kind: "windows" };
  if (platform ? platform === "linux" : /Linux|X11/.test(ua))
    return { kind: "linux" };
  return { kind: "unknown" };
}

/** "142 MB" (decimal megabytes, as the OS file managers show). */
export function formatBytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}
