import { afterAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { DesktopRelease } from "@/lib/desktop-release";
import {
  buildRelease,
  checkBaseUrl,
  DEFAULT_REQUIREMENTS,
  isCalendarDate,
  type Options,
  parsePrevious,
} from "@/scripts/desktop-web-release";

const root = mkdtempSync(path.join(tmpdir(), "desktop-web-release-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VERSION = "1.0.0-beta.1";
const FILES: Record<string, string> = {
  [`tinydocy-${VERSION}-arm64.dmg`]: "mac arm",
  [`tinydocy-${VERSION}-x64.dmg`]: "mac intel",
  [`tinydocy-${VERSION}-arm64.dmg.blockmap`]: "map",
  [`tinydocy-${VERSION}-setup.exe`]: "windows!",
  [`tinydocy_${VERSION}_amd64.deb`]: "deb",
  [`tinydocy-${VERSION}-x86_64.AppImage`]: "appimage",
  "latest-mac.yml": "version: 1",
};

const hex = (text: string) => createHash("sha256").update(text).digest("hex");

/** A release folder as release-desktop.yml leaves it. */
const makeRelease = (
  name: string,
  files = FILES,
  sums = (n: string, body: string) => `${hex(body)}  ${n}\n`,
) => {
  const dir = path.join(root, name);
  mkdirSync(dir);
  let text = "";
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, file), body);
    text += sums(file, body);
  }
  writeFileSync(path.join(dir, "SHA256SUMS"), text);
  return dir;
};

const options = (dir: string, extra: Partial<Options> = {}): Options => ({
  dir,
  version: VERSION,
  baseUrl: "https://feed.example/desktop/beta",
  date: "2027-01-15",
  ...extra,
});

describe("desktop-web-release", () => {
  const release = buildRelease(options(makeRelease("ok")));

  it("lists the installers in download order, with sizes and hex sums", () => {
    expect(release.files.map((f) => f.name)).toEqual([
      `tinydocy-${VERSION}-arm64.dmg`,
      `tinydocy-${VERSION}-x64.dmg`,
      `tinydocy-${VERSION}-setup.exe`,
      `tinydocy-${VERSION}-x86_64.AppImage`,
      `tinydocy_${VERSION}_amd64.deb`,
    ]);
    expect(release.files[2]).toEqual({
      os: "windows",
      arch: "x64",
      format: "exe",
      name: `tinydocy-${VERSION}-setup.exe`,
      bytes: 8,
      sha256: hex("windows!"),
      url: `https://feed.example/desktop/beta/tinydocy-${VERSION}-setup.exe`,
    });
  });

  it("fills the record from the version", () => {
    expect(release).toMatchObject({
      version: VERSION,
      channel: "beta",
      date: "2027-01-15",
      notesUrl: "/releases#1-0-0-beta-1",
      notice: null,
      requirements: DEFAULT_REQUIREMENTS,
    });
  });

  it("keeps the hand-edited notice and requirements", () => {
    const previous = {
      ...release,
      notice: "Updates are paused.",
      requirements: { macos: "13", windows: "11", linuxTested: ["Fedora 41"] },
    } satisfies DesktopRelease;
    const next = buildRelease(options(makeRelease("keep"), { previous }));
    expect(next.notice).toBe("Updates are paused.");
    expect(next.requirements.linuxTested).toEqual(["Fedora 41"]);
    const cleared = buildRelease(
      options(makeRelease("clear"), { previous, notice: null }),
    );
    expect(cleared.notice).toBeNull();
  });

  it("refuses a file that does not match its sum", () => {
    const dir = makeRelease(
      "tampered",
      FILES,
      (n, body) => `${hex(n.endsWith(".exe") ? "other" : body)}  ${n}\n`,
    );
    expect(() => buildRelease(options(dir))).toThrow(/checksum mismatch/);
  });

  it("refuses a listed file that is missing", () => {
    const dir = makeRelease("missing");
    rmSync(path.join(dir, `tinydocy_${VERSION}_amd64.deb`));
    expect(() => buildRelease(options(dir))).toThrow(/missing/);
  });

  it("refuses installers of another version", () => {
    expect(() =>
      buildRelease(options(makeRelease("other"), { version: "1.0.0-beta.2" })),
    ).toThrow(/not version/);
  });

  it("refuses internal builds and bad inputs", () => {
    const dir = makeRelease("inputs");
    expect(() =>
      buildRelease(options(dir, { version: "0.1.0-internal.1" })),
    ).toThrow(/internal/);
    expect(() =>
      buildRelease(
        options(dir, { version: "0.1.0-internal.1", channel: "beta" }),
      ),
    ).toThrow(/internal/);
    expect(() => buildRelease(options(dir, { date: "15/01/2027" }))).toThrow();
    expect(() =>
      buildRelease(options(dir, { baseUrl: "http://feed.example/" })),
    ).toThrow(/https/);
  });

  it("refuses a folder without SHA256SUMS or without installers", () => {
    const empty = path.join(root, "empty");
    mkdirSync(empty);
    expect(() => buildRelease(options(empty))).toThrow(/no SHA256SUMS/);
    const onlyYml = makeRelease("yml", { "latest.yml": "x" });
    expect(() => buildRelease(options(onlyYml))).toThrow(/no installer/);
  });

  it("never takes beta installers for a stable version", () => {
    const beta = makeRelease("stable-over-beta");
    expect(() => buildRelease(options(beta, { version: "1.0.0" }))).toThrow(
      /is not version 1\.0\.0/,
    );
  });

  it("refuses a partial folder unless asked", () => {
    const only = Object.fromEntries(
      Object.entries(FILES).filter(([name]) => !name.endsWith(".deb")),
    );
    const dir = makeRelease("partial", only);
    expect(() => buildRelease(options(dir))).toThrow(
      /missing installers: linux\/x64\/deb/,
    );
    const partial = buildRelease(options(dir, { allowPartial: true }));
    expect(partial.files.map((f) => f.format)).not.toContain("deb");
  });

  it("refuses a dry run's version", () => {
    expect(() =>
      buildRelease(
        options(makeRelease("dryrun"), { version: "0.0.0-dryrun.42" }),
      ),
    ).toThrow(/dry run/);
  });

  it("refuses a symbolic link in place of an installer", () => {
    const dir = makeRelease("link");
    const name = `tinydocy-${VERSION}-setup.exe`;
    const target = path.join(root, "outside.exe");
    writeFileSync(target, "windows!");
    rmSync(path.join(dir, name));
    symlinkSync(target, path.join(dir, name));
    expect(() => buildRelease(options(dir))).toThrow(/not a plain file/);
  });

  it("refuses CRLF sums", () => {
    const dir = makeRelease(
      "crlf",
      FILES,
      (n, body) => `${hex(body)}  ${n}\r\n`,
    );
    expect(() => buildRelease(options(dir))).toThrow(/CRLF/);
  });

  it("checks real calendar dates", () => {
    expect(isCalendarDate("2027-01-15")).toBe(true);
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-13-45")).toBe(false);
    expect(() =>
      buildRelease(options(makeRelease("date"), { date: "2027-13-45" })),
    ).toThrow(/real/);
  });

  it("shape-checks the current record before reusing it", () => {
    const good = {
      notice: null,
      requirements: { macos: "13", windows: "11", linuxTested: ["Fedora 41"] },
      files: [],
    };
    expect(parsePrevious(JSON.stringify(good))).toEqual({
      notice: null,
      requirements: good.requirements,
    });
    for (const bad of [
      { ...good, notice: 3 },
      { ...good, requirements: { macos: "13", windows: "11" } },
      { ...good, requirements: { ...good.requirements, linuxTested: [1] } },
      { notice: null },
    ]) {
      expect(() => parsePrevious(JSON.stringify(bad))).toThrow(
        /current record/,
      );
    }
    expect(() => parsePrevious("{")).toThrow();
  });

  it("normalizes the feed URL", () => {
    expect(checkBaseUrl("https://feed.example/desktop/beta")).toBe(
      "https://feed.example/desktop/beta/",
    );
    expect(() => checkBaseUrl("https://feed.example/?x=1")).toThrow();
    expect(() => checkBaseUrl("https://user:pw@feed.example/")).toThrow();
  });
});

describe("signing (OB4)", () => {
  it("a record keeps who signed, and starts unsigned", () => {
    const previous = parsePrevious(
      JSON.stringify({
        notice: null,
        requirements: { macos: "13", windows: "10", linuxTested: [] },
        signing: { mac: "Developer ID Application: X (T1)", windows: null },
      }),
    );
    expect(previous.signing).toEqual({
      mac: "Developer ID Application: X (T1)",
      windows: null,
    });
    expect(() =>
      parsePrevious(
        JSON.stringify({
          notice: null,
          requirements: { macos: "13", windows: "10", linuxTested: [] },
          signing: { mac: 3, windows: null },
        }),
      ),
    ).toThrow("signing");
  });
});
