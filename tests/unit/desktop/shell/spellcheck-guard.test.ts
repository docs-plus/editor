/**
 * #100 / SEC-002: the spellcheck guard is installed before any session
 * exists and configures every session it sees. Electron is faked. On
 * Linux, main copies the bundled dictionaries into userData and turns
 * spellcheck on for them, with a closed download URL; macOS and Windows
 * keep the OS spellchecker.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Listener = (...args: unknown[]) => void;
const appListeners = new Map<string, Listener[]>();
const ready = false;
const ROOT = resolve(import.meta.dir, "../../../..");
const userData = mkdtempSync(join(tmpdir(), "tinydocy-spellcheck-"));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

function fakeSession() {
  const calls: string[] = [];
  return {
    calls,
    setSpellCheckerDictionaryDownloadURL: (url: string) =>
      calls.push(`url ${url}`),
    setSpellCheckerLanguages: (langs: string[]) =>
      calls.push(`langs ${langs.join(",")}`),
    setSpellCheckerEnabled: (on: boolean) => calls.push(`enabled ${on}`),
    on: (event: string) => calls.push(`on ${event}`),
  };
}
const defaultSession = fakeSession();

mock.module("electron", () => ({
  app: {
    on: (event: string, listener: Listener) => {
      appListeners.set(event, [...(appListeners.get(event) ?? []), listener]);
    },
    isReady: () => ready,
    // The staged app root holds `dictionaries/`; the repo's resources do too.
    getAppPath: () => join(ROOT, "desktop/resources"),
    getPath: () => userData,
  },
  session: { defaultSession },
  // Bun keeps the export names of the first `electron` mock in the shared
  // test process, so every mock of it exports the same names
  // (device-refusals.test.ts needs `shell`).
  shell: { openExternal: async () => {} },
}));

describe("spellcheckPlan", () => {
  test("macOS and Windows keep the OS spellchecker", async () => {
    const { spellcheckPlan } = await import("@/desktop/main/spellcheck");
    expect(spellcheckPlan("darwin", ["en-US"])).toBeNull();
    expect(spellcheckPlan("win32", ["en-US"])).toBeNull();
  });

  test("Linux: bundled languages on, the download URL closed", async () => {
    const { CLOSED_DOWNLOAD_URL, spellcheckPlan } = await import(
      "@/desktop/main/spellcheck"
    );
    expect(CLOSED_DOWNLOAD_URL).toBe("http://127.0.0.1:9/");
    expect(spellcheckPlan("linux", ["en-US"])).toEqual({
      downloadUrl: CLOSED_DOWNLOAD_URL,
      languages: ["en-US"],
      enabled: true,
    });
    // Nothing could be copied: off, and still no network.
    expect(spellcheckPlan("linux", [])).toEqual({
      downloadUrl: CLOSED_DOWNLOAD_URL,
      languages: [],
      enabled: false,
    });
  });
});

test("installs on session-created before ready, and configures each session", async () => {
  const { installSpellcheckGuard } = await import("@/desktop/main/spellcheck");
  installSpellcheckGuard();
  expect(appListeners.get("session-created")).toHaveLength(1);
  expect(defaultSession.calls).toEqual([]); // not ready yet: nothing touched

  const created = fakeSession();
  appListeners.get("session-created")?.[0](created);
  if (process.platform === "linux") {
    expect(existsSync(join(userData, "Dictionaries", "en-US-10-2.bdic"))).toBe(
      true,
    );
    expect(created.calls.slice(0, 3)).toEqual([
      "url http://127.0.0.1:9/",
      "langs en-US",
      "enabled true",
    ]);
  } else {
    expect(existsSync(join(userData, "Dictionaries"))).toBe(false);
    expect(created.calls.filter((c) => !c.startsWith("on "))).toEqual([]);
  }
  expect(created.calls).toContain("on spellcheck-dictionary-initialized");
  expect(created.calls).toContain("on spellcheck-dictionary-download-begin");

  // Idempotent per session.
  appListeners.get("session-created")?.[0](created);
  expect(
    created.calls.filter((c) => c === "on spellcheck-dictionary-initialized"),
  ).toHaveLength(1);
});
