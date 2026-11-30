/**
 * The web's record of the current desktop release (brand spec §4.2 "Data
 * source", B3): `lib/desktop-release.json`, written by
 * `scripts/desktop-web-release.ts` from a release's `SHA256SUMS` and read
 * at build time by the download page (OB4). Pure: no Node or DOM APIs.
 */

export type DesktopOs = "mac" | "windows" | "linux";
export type DesktopFormat = "dmg" | "exe" | "deb" | "AppImage";
export type DesktopChannel = "stable" | "beta";

export interface DesktopReleaseFile {
  os: DesktopOs;
  arch: "arm64" | "x64";
  format: DesktopFormat;
  name: string;
  bytes: number;
  /** SHA-256, lowercase hex: what `shasum -a 256` prints. */
  sha256: string;
  url: string;
}

export interface DesktopRelease {
  version: string;
  channel: DesktopChannel;
  /** The release day, `YYYY-MM-DD` (UTC). */
  date: string;
  notesUrl: string;
  /** The halt note shown above the download hero, or null. */
  notice: string | null;
  requirements: {
    macos: string;
    windows: string;
    linuxTested: string[];
  };
  files: DesktopReleaseFile[];
}

/** A version a `desktop-v*` tag may carry (release-desktop.yml checks it). */
export const DESKTOP_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(internal|beta)\.(0|[1-9]\d*))?$/;

/** Prerelease builds default to Beta (plan P3.3); internal ones ship nowhere. */
export function channelOf(version: string): DesktopChannel {
  const match = version.match(DESKTOP_VERSION);
  if (!match) throw new Error(`not a desktop version: ${version}`);
  if (match[5] === "internal")
    throw new Error(`${version} is an internal build, not on the feed`);
  return match[5] === "beta" ? "beta" : "stable";
}

/** `1.0.0-beta.1` → `/releases#1-0-0-beta-1` (brand spec §4.2). */
export const notesUrlOf = (version: string) =>
  `/releases#${version.replace(/\./g, "-")}`;

/**
 * What a downloadable installer is, from its electron-builder name
 * (`desktop/build/electron-builder.yml`); null for everything else in a
 * release (update payloads, block maps, `latest*.yml`, the SBOM).
 */
export function classifyFile(
  name: string,
): Pick<DesktopReleaseFile, "os" | "arch" | "format"> | null {
  if (name.endsWith(".dmg")) {
    const arch = name.match(/-(arm64|x64)\.dmg$/)?.[1];
    return arch
      ? { os: "mac", arch: arch as "arm64" | "x64", format: "dmg" }
      : null;
  }
  // The NSIS installer is x64 only (brand spec §4.3: no Windows on Arm).
  if (name.endsWith("-setup.exe"))
    return { os: "windows", arch: "x64", format: "exe" };
  if (/_(amd64|x64)\.deb$/.test(name))
    return { os: "linux", arch: "x64", format: "deb" };
  if (/-(x86_64|x64)\.AppImage$/.test(name))
    return { os: "linux", arch: "x64", format: "AppImage" };
  return null;
}

/** `sha256sum` output → file name → hex. Rejects any other line. */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const match = line.match(/^([0-9a-f]{64}) [ *]([^/\\]+)$/);
    if (!match) throw new Error(`bad SHA256SUMS line: ${line}`);
    if (sums.has(match[2])) throw new Error(`listed twice: ${match[2]}`);
    sums.set(match[2], match[1]);
  }
  return sums;
}

const OS_ORDER: Record<DesktopOs, number> = { mac: 0, windows: 1, linux: 2 };
const ARCH_ORDER = { arm64: 0, x64: 1 } as const;

/** The download page's order: Mac (Apple Silicon first), Windows, Linux. */
export const compareFiles = (a: DesktopReleaseFile, b: DesktopReleaseFile) =>
  OS_ORDER[a.os] - OS_ORDER[b.os] ||
  ARCH_ORDER[a.arch] - ARCH_ORDER[b.arch] ||
  a.format.localeCompare(b.format);
