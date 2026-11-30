/**
 * The download page's names for builds (brand design §4.2): links are named
 * in full ("Download for Mac, Apple Silicon, DMG, 142 MB"). Pure.
 */
import type {
  DesktopRelease,
  DesktopReleaseFile,
  DesktopSigning,
} from "@/lib/desktop-release";
import { formatBytes } from "@/lib/download-detect";

const OS_NAMES = { mac: "Mac", windows: "Windows", linux: "Linux" } as const;

export function archName(file: DesktopReleaseFile): string {
  if (file.os === "mac")
    return file.arch === "arm64" ? "Apple Silicon" : "Intel";
  return file.arch === "arm64" ? "Arm 64-bit" : "x64";
}

export function formatName(file: DesktopReleaseFile): string {
  return file.format === "AppImage" ? "AppImage" : file.format.toUpperCase();
}

/** What the build is for, in words, for its row and its link. */
export function buildLabel(file: DesktopReleaseFile): string {
  return `${OS_NAMES[file.os]}, ${archName(file)}, ${formatName(file)}`;
}

/** The full name of a download link (§4.2 accessibility). */
export function downloadLinkName(file: DesktopReleaseFile): string {
  return `Download for ${buildLabel(file)}, ${formatBytes(file.bytes)}`;
}

/** The note beside a build, where people choose between two. */
export function buildNote(file: DesktopReleaseFile): string | null {
  if (file.os === "mac")
    return file.arch === "x64"
      ? "For Macs with an Intel processor"
      : "For Macs with Apple silicon (M1 and later)";
  if (file.format === "deb")
    return "Debian and Ubuntu. Recommended on Ubuntu 24.04 and later";
  if (file.format === "AppImage")
    return "Other distributions. Needs FUSE 2 (libfuse2t64 on Ubuntu)";
  return null;
}

/** The default build for an OS (the hero's primary button). */
export function primaryFile(
  release: DesktopRelease,
  os: DesktopReleaseFile["os"],
  arch?: DesktopReleaseFile["arch"],
): DesktopReleaseFile | null {
  const files = release.files.filter((file) => file.os === os);
  return (
    files.find((file) => !arch || file.arch === arch) ??
    (os === "linux"
      ? (files.find((file) => file.format === "deb") ?? null)
      : (files[0] ?? null))
  );
}

/** Who signed each OS's builds; unsigned when the record doesn't say. */
export function signingOf(release: DesktopRelease): DesktopSigning {
  const signing = release.signing;
  const name = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  return { mac: name(signing?.mac), windows: name(signing?.windows) };
}

/** The hero's build for what was detected, or null for the neutral hero. */
export function chosenFile(
  release: DesktopRelease,
  detected: { kind: string; arch?: "arm64" | "x64" } | null,
): DesktopReleaseFile | null {
  switch (detected?.kind) {
    case "mac": {
      const intel = release.files.find(
        (file) => file.os === "mac" && file.arch === "x64",
      );
      return detected.arch === "x64" && intel
        ? intel
        : primaryFile(release, "mac", "arm64");
    }
    case "windows":
      return primaryFile(release, "windows");
    case "linux":
      return primaryFile(release, "linux");
    default:
      return null;
  }
}

/** A beta badge until 1.0.0, or on the beta channel (§4.2). */
export function isBeta(release: DesktopRelease): boolean {
  return release.channel === "beta" || release.version.startsWith("0.");
}

/** "8 Dec 2027" from `YYYY-MM-DD`, in UTC so the server and browser agree. */
export function releaseDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
