import { describe, expect, it } from "bun:test";

import {
  channelOf,
  classifyFile,
  compareFiles,
  type DesktopReleaseFile,
  notesUrlOf,
  parseSha256Sums,
} from "@/lib/desktop-release";

describe("desktop release record", () => {
  it("defaults prereleases to Beta and refuses internal builds", () => {
    expect(channelOf("1.0.0")).toBe("stable");
    expect(channelOf("1.0.0-beta.3")).toBe("beta");
    expect(() => channelOf("0.1.0-internal.2")).toThrow(/internal/);
    expect(() => channelOf("1.0")).toThrow();
  });

  it("links the release notes by version", () => {
    expect(notesUrlOf("1.0.0-beta.1")).toBe("/releases#1-0-0-beta-1");
  });

  it.each([
    ["tinydocy-1.0.0-arm64.dmg", { os: "mac", arch: "arm64", format: "dmg" }],
    ["tinydocy-1.0.0-x64.dmg", { os: "mac", arch: "x64", format: "dmg" }],
    ["tinydocy-1.0.0-setup.exe", { os: "windows", arch: "x64", format: "exe" }],
    ["tinydocy_1.0.0_amd64.deb", { os: "linux", arch: "x64", format: "deb" }],
    [
      "tinydocy-1.0.0-x86_64.AppImage",
      { os: "linux", arch: "x64", format: "AppImage" },
    ],
  ])("classifies %s", (name, kind) => {
    expect(classifyFile(name)).toEqual(kind as never);
  });

  it.each([
    "tinydocy-1.0.0-arm64.dmg.blockmap",
    "tinydocy-1.0.0-arm64-mac.zip",
    "latest-mac.yml",
    "latest-linux.yml",
    "tinydocy-1.0.0-setup.exe.blockmap",
    "TinyDocy-1.0.0-sbom.cdx.json",
    "tinydocy-1.0.0.dmg",
    "SHA256SUMS",
  ])("leaves %s out of the downloads", (name) => {
    expect(classifyFile(name)).toBeNull();
  });

  it("reads sha256sum output, text or binary mode", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const sums = parseSha256Sums(`${a}  one.dmg\n${b} *two.exe\n`);
    expect([...sums]).toEqual([
      ["one.dmg", a],
      ["two.exe", b],
    ]);
  });

  it.each([
    ["uppercase hex", `${"A".repeat(64)}  x.dmg`],
    ["a short digest", `${"a".repeat(63)}  x.dmg`],
    ["a path", `${"a".repeat(64)}  ../x.dmg`],
    ["a Windows path", `${"a".repeat(64)}  dir\\x.dmg`],
    ["a duplicate", `${"a".repeat(64)}  x.dmg\n${"b".repeat(64)}  x.dmg`],
  ])("refuses %s", (_, text) => {
    expect(() => parseSha256Sums(text)).toThrow();
  });

  it("orders Mac (Apple Silicon first), Windows, then Linux", () => {
    const file = (
      os: DesktopReleaseFile["os"],
      arch: DesktopReleaseFile["arch"],
      format: DesktopReleaseFile["format"],
    ) => ({ os, arch, format, name: "", bytes: 0, sha256: "", url: "" });
    const files = [
      file("linux", "x64", "deb"),
      file("windows", "x64", "exe"),
      file("linux", "x64", "AppImage"),
      file("mac", "x64", "dmg"),
      file("mac", "arm64", "dmg"),
    ].sort(compareFiles);
    expect(files.map((f) => `${f.os}-${f.arch}-${f.format}`)).toEqual([
      "mac-arm64-dmg",
      "mac-x64-dmg",
      "windows-x64-exe",
      "linux-x64-AppImage",
      "linux-x64-deb",
    ]);
  });
});
