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
  /**
   * Who signed the builds (brand spec §4.2 item 6; OB4), edited by hand
   * like `notice`: the macOS Developer ID ("Developer ID Application: <name>
   * (<Team ID>)", notarized by Apple) and the Windows publisher, each null
   * while that OS's builds are unsigned. The download page's first-launch
   * notes follow it; a record without it reads as unsigned.
   */
  signing?: DesktopSigning;
}

export interface DesktopSigning {
  mac: string | null;
  windows: string | null;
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

type InstallerKind = Pick<DesktopReleaseFile, "os" | "arch" | "format">;

/**
 * Every installer a release carries (release-desktop.yml's package legs):
 * the download page needs all five unless a partial record is asked for.
 */
export const REQUIRED_INSTALLERS: readonly InstallerKind[] = [
  { os: "mac", arch: "arm64", format: "dmg" },
  { os: "mac", arch: "x64", format: "dmg" },
  { os: "windows", arch: "x64", format: "exe" },
  { os: "linux", arch: "x64", format: "deb" },
  { os: "linux", arch: "x64", format: "AppImage" },
];

export const kindKey = (kind: InstallerKind) =>
  `${kind.os}/${kind.arch}/${kind.format}`;

/**
 * What a downloadable installer is, from the suffix of its electron-builder
 * name (`desktop/build/electron-builder.yml`), whatever its version; null
 * for everything else in a release (update payloads, block maps,
 * `latest*.yml`, the SBOM).
 */
export function classifyFile(name: string): InstallerKind | null {
  const dmg = name.match(/-(arm64|x64)\.dmg$/)?.[1];
  if (dmg) return { os: "mac", arch: dmg as "arm64" | "x64", format: "dmg" };
  // The NSIS installer is x64 only (brand spec §4.3: no Windows on Arm).
  if (name.endsWith("-setup.exe"))
    return { os: "windows", arch: "x64", format: "exe" };
  if (/_(amd64|x64)\.deb$/.test(name))
    return { os: "linux", arch: "x64", format: "deb" };
  if (/-(x86_64|x64)\.AppImage$/.test(name))
    return { os: "linux", arch: "x64", format: "AppImage" };
  return null;
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `name` is exactly an installer of `version`, as electron-builder
 * names it: `<app>-<version>-<arch>.dmg`, `<app>-<version>-setup.exe`,
 * `<app>_<version>_<arch>.deb`, `<app>-<version>-<arch>.AppImage`. So
 * `1.0.0` is neither `1.0.0-beta.1` nor `11.0.0`, and `beta.1` is not
 * `beta.10`.
 */
export function isInstallerOf(name: string, version: string): boolean {
  const app = "[A-Za-z][A-Za-z0-9]*";
  const v = escapeRegExp(version);
  return [
    new RegExp(`^${app}-${v}-(arm64|x64)\\.dmg$`),
    new RegExp(`^${app}-${v}-setup\\.exe$`),
    new RegExp(`^${app}_${v}_(amd64|x64)\\.deb$`),
    new RegExp(`^${app}-${v}-(x86_64|x64)\\.AppImage$`),
  ].some((pattern) => pattern.test(name));
}

/** `sha256sum` output → file name → hex. Rejects any other line. */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  if (text.includes("\r")) throw new Error("SHA256SUMS has CRLF line endings");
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
