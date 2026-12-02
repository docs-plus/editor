/**
 * P2.9b: the Settings window's page over a fake bridge (panes, the
 * vertical tablist, the last pane, General through `prefs.set`), its pane
 * helpers, the Page and Writing resets with Undo, and how a desktop page
 * hands its own theme choice to main.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  DEFAULT_PREFS,
  type DesktopPrefs,
  mergePrefs,
  type PrefsPatch,
  parsePrefs,
} from "@/desktop/shared/prefs-contract";
import type { UpdateStatus } from "@/desktop/shared/update-contract";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Listener = (payload: unknown) => void;

/** A bridge that answers like main, and lets a test emit main's events. */
function fakeBridge(initial: Partial<DesktopPrefs> = {}) {
  let prefs: DesktopPrefs = { ...DEFAULT_PREFS, ...initial };
  const calls: Array<[string, unknown]> = [];
  const listeners = new Map<string, Set<Listener>>();
  const emit = (channel: string, payload: unknown) => {
    for (const listener of listeners.get(channel) ?? []) listener(payload);
  };
  const bridge = {
    build: "test",
    platform: "darwin",
    invoke: async (channel: string, args: unknown) => {
      calls.push([channel, args]);
      if (channel === "prefs.get") return { ok: true, value: prefs };
      if (channel === "prefs.set") {
        // As main merges a patch (`updates` one level deep).
        prefs = parsePrefs(
          mergePrefs(JSON.stringify(prefs), args as PrefsPatch),
        );
        emit("prefs.changed", prefs);
        return { ok: true, value: prefs };
      }
      if (channel === "backup.status")
        return {
          ok: true,
          value: {
            libraryPath: "~/Library/Application Support/TinyDocy/library",
            lastCopy: null,
            copies: 0,
            running: false,
            failed: false,
            readOnly: false,
            ...FOLDER_STATUS,
          },
        };
      return { ok: true, value: null };
    },
    on: (channel: string, listener: Listener) => {
      const set = listeners.get(channel) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    },
  } as unknown as TinydocyBridge;
  return { bridge, calls, emit, prefs: () => prefs };
}

/** The readable backup folder's part of `backup.status`. */
const FOLDER_STATUS = {
  backupFolder: "~/TinyDocy Backups",
  backupCloud: null,
  lastBackup: null,
  backupRunning: false,
  backupProblem: null,
  backupHeld: 0,
} as const;

const html = document.documentElement;
let mounted: { root: Root; container: HTMLElement } | null = null;

async function renderSettings(bridge: TinydocyBridge, search = "") {
  window.tinydocy = bridge;
  window.history.replaceState(null, "", `/settings${search}`);
  const { SettingsRoot } = await importFresh<
    typeof import("@/components/settings/settings-root")
  >("@/components/settings/settings-root");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(createElement(SettingsRoot));
  });
  // prefs.get, then the pane.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const tab = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (node) => node.textContent === name,
  ) as HTMLElement;

beforeEach(() => localStorage.clear());

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  // The panes start the page's prefs runtime; left running, it rewrites
  // <html> in later files.
  const runtime = await import("@/lib/prefs/runtime");
  runtime.startPrefsRuntime()();
  delete window.tinydocy;
  localStorage.clear();
  for (const name of [...html.attributes].map(({ name }) => name))
    if (name.startsWith("data-") || name === "spellcheck")
      html.removeAttribute(name);
  html.removeAttribute("style");
  html.classList.remove("dark");
  // Painting dark adds the theme-color meta; a later file expects none.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.remove();
  resetModules();
});

describe("Settings window", () => {
  it("opens on the last pane, as a vertical tablist with one Tab stop", async () => {
    const fake = fakeBridge({ settingsPane: "writing" });
    const container = await renderSettings(fake.bridge);
    const list = container.querySelector('[role="tablist"]');
    expect(list?.getAttribute("aria-orientation")).toBe("vertical");
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((node) => node.textContent)).toEqual([
      "General",
      "Page",
      "Writing",
      "Storage",
      "Updates",
      "About",
    ]);
    expect(tabs.map((node) => node.getAttribute("tabindex"))).toEqual([
      "-1",
      "-1",
      "0",
      "-1",
      "-1",
      "-1",
    ]);
    expect(document.title).toBe("Writing");
    expect(document.activeElement).toBe(tab(container, "Writing"));
    const panel = container.querySelector('[role="tabpanel"]');
    expect(panel?.getAttribute("aria-labelledby")).toBe(
      tab(container, "Writing").id,
    );
  });

  it("?pane= wins, and the pane shown is remembered", async () => {
    const fake = fakeBridge();
    await renderSettings(fake.bridge, "?pane=storage");
    expect(document.title).toBe("Storage");
    expect(fake.prefs().settingsPane).toBe("storage");
  });

  it("↑ ↓ Home End move between panes and choose them", async () => {
    const fake = fakeBridge();
    const container = await renderSettings(fake.bridge);
    const press = async (key: string) => {
      await act(async () => {
        (document.activeElement as HTMLElement).dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });
    };
    await press("ArrowDown");
    expect(document.title).toBe("Page");
    await press("End");
    expect(document.title).toBe("About");
    await press("ArrowDown");
    expect(document.title).toBe("General");
    await press("ArrowUp");
    expect(document.activeElement).toBe(tab(container, "About"));
  });

  it("settings.pane switches the open window", async () => {
    const fake = fakeBridge();
    await renderSettings(fake.bridge);
    await act(async () => fake.emit("settings.pane", { pane: "page" }));
    expect(document.title).toBe("Page");
  });

  it("General writes Appearance through prefs.set, and Reset offers Undo", async () => {
    const fake = fakeBridge();
    const container = await renderSettings(fake.bridge);
    const dark = [...container.querySelectorAll("label")].find(
      (label) => label.textContent === "Dark",
    );
    await act(async () => {
      dark?.querySelector<HTMLElement>('[role="radio"]')?.click();
    });
    expect(fake.prefs().appearance).toBe("dark");
    const announce = await import("@/lib/announce");
    const reset = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset to defaults",
    );
    await act(async () => reset?.click());
    expect(fake.prefs().appearance).toBe("system");
    const notice = announce.getNotice();
    expect(notice?.text).toBe("General settings reset on this computer.");
    await act(async () => notice?.action?.run());
    expect(fake.prefs().appearance).toBe("dark");
  });

  it("Page shows this computer's scope and no per-window rows", async () => {
    const fake = fakeBridge({ settingsPane: "page" });
    const container = await renderSettings(fake.bridge);
    expect(container.textContent).toContain(
      "For all documents on this computer.",
    );
    expect(container.textContent).not.toContain("Reading mode");
    expect(container.textContent).not.toContain("Show the outline");
  });

  it("outside the app it says so", async () => {
    const container = await renderSettings(
      undefined as unknown as TinydocyBridge,
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Settings are available in the TinyDocy app.",
    );
  });
});

describe("Storage › Back up now (#216 review)", () => {
  it("a copy that finished before the status check clears the spinner and says so", async () => {
    const fake = fakeBridge({ settingsPane: "storage" });
    let taken = false;
    const invoke = fake.bridge.invoke.bind(fake.bridge);
    (fake.bridge as { invoke: unknown }).invoke = async (
      channel: string,
      args: unknown,
    ) => {
      if (channel === "backup.now") {
        taken = true;
        return { ok: true, value: { started: true } };
      }
      if (channel === "backup.status")
        return {
          ok: true,
          value: {
            libraryPath: "~/library",
            lastCopy: taken ? "2026-11-30" : null,
            copies: taken ? 1 : 0,
            running: false,
            failed: false,
            readOnly: false,
            ...FOLDER_STATUS,
            lastBackup: taken ? Date.now() : null,
          },
        };
      return invoke(channel as never, args as never);
    };
    const container = await renderSettings(fake.bridge);
    const button = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("Back up now"),
    ) as HTMLButtonElement;
    expect(button.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    await act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const announce = await import("@/lib/announce");
    expect(announce.getNotice()?.text).toBe("Backed up.");
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(container.querySelector(".st-spinner")).toBeNull();
    // The status line is not a second live region.
    expect(
      container.querySelector(".st-status")?.getAttribute("aria-live"),
    ).toBeNull();
  });
});

describe("Updates (P3.3, UX §5.7, preferences rows 22–23)", () => {
  const baseStatus: UpdateStatus = {
    mode: "in-app",
    phase: "up-to-date",
    version: "1.3.2",
    available: null,
    percent: null,
    // Today, so "Checked today at …" holds whatever day the suite runs.
    checkedAt: new Date(new Date().setHours(9, 14, 0, 0)).getTime(),
    channel: "stable",
    channelChosen: false,
    failed: null,
    refusal: null,
    archNote: null,
  };

  function updatesBridge(status: UpdateStatus) {
    const fake = fakeBridge({ settingsPane: "updates" });
    const invoke = fake.bridge.invoke.bind(fake.bridge);
    (fake.bridge as { invoke: unknown }).invoke = async (
      channel: string,
      args: unknown,
    ) => {
      if (channel === "update.status" || channel === "update.check") {
        fake.calls.push([channel, args]);
        return { ok: true, value: status };
      }
      if (channel === "update.restart") {
        fake.calls.push([channel, args]);
        return { ok: true, value: { restarting: true } };
      }
      return invoke(channel as never, args as never);
    };
    return fake;
  }

  it("shows the two preferences, the status and its one action", async () => {
    const fake = updatesBridge(baseStatus);
    const container = await renderSettings(fake.bridge);
    expect(document.title).toBe("Updates");
    const toggle = container.querySelector('[role="switch"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    const radios = [...container.querySelectorAll('[role="radio"]')];
    expect(radios.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(container.querySelector(".st-status")?.textContent).toMatch(
      /^TinyDocy 1\.3\.2 is up to date\. Checked today at /,
    );
    expect(container.textContent).toContain(
      "Checking for updates sends only the app version",
    );
    const check = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Check Now",
    ) as HTMLButtonElement;
    await act(async () => {
      check.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.calls.some(([channel]) => channel === "update.check")).toBe(
      true,
    );
  });

  it("choosing a channel stores it; the switch writes updates.auto", async () => {
    const fake = updatesBridge(baseStatus);
    const container = await renderSettings(fake.bridge);
    const beta = container.querySelectorAll<HTMLElement>('[role="radio"]')[1];
    await act(async () => {
      beta.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.calls).toContainEqual([
      "prefs.set",
      { updates: { channel: "beta" } },
    ]);
    const toggle = container.querySelector<HTMLElement>('[role="switch"]');
    await act(async () => {
      toggle?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.calls).toContainEqual([
      "prefs.set",
      { updates: { auto: false } },
    ]);
  });

  it("follows update.changed: downloading, then Restart Now", async () => {
    const fake = updatesBridge(baseStatus);
    const container = await renderSettings(fake.bridge);
    await act(async () => {
      fake.emit("update.changed", {
        ...baseStatus,
        phase: "downloading",
        available: "1.4.0",
        percent: 45,
      });
    });
    expect(container.querySelector(".st-status")?.textContent).toBe(
      "Downloading TinyDocy 1.4.0… 45%",
    );
    expect(container.querySelector("progress")?.getAttribute("value")).toBe(
      "45",
    );
    await act(async () => {
      fake.emit("update.changed", {
        ...baseStatus,
        phase: "downloaded",
        available: "1.4.0",
      });
    });
    const restart = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Restart Now",
    ) as HTMLButtonElement;
    await act(async () => {
      restart.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.calls.some(([channel]) => channel === "update.restart")).toBe(
      true,
    );
  });

  it("status lines (UX §5.7)", async () => {
    const { statusLine, archLine } = await import(
      "@/components/settings/panes/updates-pane"
    );
    const now = new Date(2026, 10, 30, 12);
    const line = (patch: Partial<UpdateStatus>) =>
      statusLine({ ...baseStatus, ...patch }, now);
    expect(line({ phase: "idle", checkedAt: null })).toEqual({
      text: "TinyDocy 1.3.2.",
      action: "check",
    });
    expect(line({ phase: "checking" }).text).toBe("Checking for updates…");
    expect(line({ phase: "available", available: "1.4.0" })).toEqual({
      text: "TinyDocy 1.4.0 is available.",
      action: "download",
    });
    expect(
      line({ mode: "manual", phase: "available", available: "1.4.0" }),
    ).toEqual({
      text: "TinyDocy 1.4.0 is available. Download it from the website to update.",
      action: "openDownloadPage",
    });
    expect(line({ phase: "downloaded", available: "1.4.0" })).toEqual({
      text: "TinyDocy 1.4.0 is ready. It installs when you restart.",
      action: "restart",
    });
    expect(line({ phase: "error", failed: "download" })).toEqual({
      text: "Couldn't download the update. TinyDocy will try again later, or you can download it from the website.",
      action: "download",
      fallback: true,
    });
    // #240 review: a check that keeps failing always has a way out.
    expect(line({ phase: "error", failed: "check" })).toEqual({
      text: "Couldn't check for updates. TinyDocy will try again later, or you can download the latest version from the website.",
      action: "check",
      fallback: true,
    });
    expect(
      line({ phase: "error", failed: "check", refusal: "clock" }).hint,
    ).toBe(
      "If this keeps happening, check that your computer's date and time are right.",
    );
    expect(
      line({ phase: "error", failed: "check", refusal: "manifest" }).hint,
    ).toBeUndefined();
    expect(line({ mode: "off", phase: "idle" })).toEqual({
      text: "TinyDocy 1.3.2. This copy doesn't check for updates.",
      action: null,
    });
    expect(archLine(baseStatus)).toBeNull();
    expect(archLine({ ...baseStatus, archNote: "rosetta" })?.download).toBe(
      false,
    );
    expect(
      archLine({ ...baseStatus, mode: "manual", archNote: "rosetta" })
        ?.download,
    ).toBe(true);
    expect(
      archLine({ ...baseStatus, archNote: "windows-arm" })?.text,
    ).toContain("Arm version");
  });
});

describe("pane helpers", () => {
  it("snapshot lines", async () => {
    const { snapshotLine } = await import(
      "@/components/settings/panes/storage-pane"
    );
    const now = new Date(2026, 10, 30, 12);
    const status = {
      libraryPath: "~",
      lastCopy: "2026-11-30",
      copies: 7,
      running: false,
      failed: false,
      readOnly: false,
      ...FOLDER_STATUS,
    };
    expect(snapshotLine(status, now)).toBe("7 kept · last taken today.");
    expect(snapshotLine({ ...status, lastCopy: "2026-11-29" }, now)).toBe(
      "7 kept · last taken yesterday.",
    );
    expect(snapshotLine({ ...status, copies: 0, lastCopy: null }, now)).toBe(
      "No daily snapshots yet. TinyDocy takes one each day you use it.",
    );
    expect(snapshotLine({ ...status, running: true }, now)).toBe(
      "Taking a snapshot…",
    );
    expect(snapshotLine({ ...status, failed: true }, now)).toContain(
      "couldn't be taken",
    );
    expect(snapshotLine({ ...status, lastCopy: "2026-11-12" }, now)).toMatch(
      /^7 kept · last taken \w{3} 12 Nov\.$|^7 kept · last taken [^.]*12[^.]*\.$/,
    );
  });

  it("backup folder lines (UX §5.1)", async () => {
    const { backupLine, cloudNote } = await import(
      "@/components/settings/panes/storage-pane"
    );
    const now = new Date(2026, 10, 30, 12);
    const status = {
      libraryPath: "~",
      lastCopy: null,
      copies: 0,
      running: false,
      failed: false,
      readOnly: false,
      ...FOLDER_STATUS,
    };
    expect(backupLine(status, now)).toBe(
      "No backup yet. TinyDocy writes one in a minute or two.",
    );
    const at = new Date(2026, 10, 30, 9, 12).getTime();
    expect(backupLine({ ...status, lastBackup: at }, now)).toMatch(
      /^Last backup: today, 0?9[:.]12/,
    );
    expect(backupLine({ ...status, backupRunning: true }, now)).toBe(
      "Backing up…",
    );
    const failing = backupLine(
      { ...status, lastBackup: at, backupProblem: "permission" },
      now,
    );
    expect(failing).toStartWith(
      "Backups aren't being written to ~/TinyDocy Backups. Your documents are safe in the library. Last backup: today,",
    );
    expect(failing).toEndWith(
      "Reason: TinyDocy isn't allowed to write to this folder.",
    );
    expect(cloudNote("icloud")).toBe(
      "Backups in this folder will also be copied to iCloud Drive.",
    );
    expect(cloudNote(null)).toBeNull();
  });

  it("version lines", async () => {
    const { versionLines } = await import(
      "@/components/settings/panes/about-pane"
    );
    expect(
      versionLines({
        version: "1.3.2",
        electron: "45.3.2",
        chrome: "142.0",
        node: "22.1",
        formatVersion: 2,
      }),
    ).toEqual([
      "TinyDocy 1.3.2",
      "Library format 2 · Electron 45.3.2 · Chrome 142.0 · Node 22.1",
    ]);
  });

  it("Reset Page and Reset Writing undo to what was there", async () => {
    const { resetPage } = await importFresh<
      typeof import("@/components/settings/panes/page-pane")
    >("@/components/settings/panes/page-pane");
    const { resetWriting } = await import(
      "@/components/settings/panes/writing-pane"
    );
    const store = await import("@/lib/prefs/store-web");
    const announce = await import("@/lib/announce");
    localStorage.setItem("tinydocy-look", "new");
    store.setPage({ style: "default", size: 20, width: "wide" });
    store.setBooleanPref("smartQuotes", false);
    resetPage();
    expect(store.getPrefs().page).toEqual({ style: "default" });
    announce.getNotice()?.action?.run();
    expect(store.getPrefs().page).toEqual({
      style: "default",
      size: 20,
      width: "wide",
    });
    resetWriting();
    expect(store.getPrefs().smartQuotes).toBe(true);
    announce.getNotice()?.action?.run();
    expect(store.getPrefs().smartQuotes).toBe(false);
  });
});

describe("appearance on desktop", () => {
  it("hands a page's own choice to main, then follows main", async () => {
    const theme = await import("@/lib/theme");
    const { installAppearanceSync } = await importFresh<
      typeof import("@/components/desktop/appearance-sync")
    >("@/components/desktop/appearance-sync");
    localStorage.setItem(theme.THEME_STORAGE_KEY, "dark");
    const fake = fakeBridge();
    const stop = installAppearanceSync(fake.bridge);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.prefs().appearance).toBe("dark");
    expect(localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("system");
    expect(html.classList.contains("dark")).toBe(true);
    // Main changes it (another window, or Settings): this page repaints.
    await fake.bridge.invoke("prefs.set", { appearance: "light" });
    expect(html.classList.contains("dark")).toBe(false);
    stop();
  });

  it("a fallback is not a choice: it just follows main", async () => {
    const theme = await import("@/lib/theme");
    const { installAppearanceSync } = await importFresh<
      typeof import("@/components/desktop/appearance-sync")
    >("@/components/desktop/appearance-sync");
    // An older browser's key makes the web store fall back to "light".
    localStorage.setItem("tinydocy-desktop-default-doc", "x");
    const fake = fakeBridge({ appearance: "dark" });
    const stop = installAppearanceSync(fake.bridge);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.calls.some(([channel]) => channel === "prefs.set")).toBe(false);
    expect(localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("system");
    expect(html.classList.contains("dark")).toBe(true);
    stop();
  });
});
