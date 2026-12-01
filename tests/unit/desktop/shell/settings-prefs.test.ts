/**
 * P2.9b: main's preferences (`desktop/shared/prefs-contract.ts`,
 * `desktop/main/prefs-store.ts`), the Settings channels' guards and the
 * Settings window's channel allowlist.
 */
import { describe, expect, test } from "bun:test";

import { displayPath } from "@/desktop/main/display-path";
import { createDocHandlers } from "@/desktop/main/doc-handlers";
import { PrefsStore } from "@/desktop/main/prefs-store";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  CALL_CHANNELS,
  calls,
  channelAllowed,
  events,
  SETTINGS_WINDOW_CHANNELS,
} from "@/desktop/shared/ipc-contract";
import {
  DEFAULT_PREFS,
  type DesktopPrefs,
  mergePrefs,
  parsePrefs,
} from "@/desktop/shared/prefs-contract";

describe("prefs contract (§5.2 Reads)", () => {
  test("nothing stored reads the defaults", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("[1,2]")).toEqual(DEFAULT_PREFS);
  });

  test("each invalid field reads its default; unknown fields are ignored", () => {
    expect(
      parsePrefs(
        JSON.stringify({
          v: 1,
          appearance: "dark",
          zoom: 33,
          settingsPane: "nope",
          future: true,
        }),
      ),
    ).toEqual({ ...DEFAULT_PREFS, appearance: "dark" });
  });

  test("a write keeps a newer build's fields and version (§5.2 Versions)", () => {
    const stored = JSON.stringify({ v: 3, appearance: "light", fonts: [1] });
    expect(JSON.parse(mergePrefs(stored, { zoom: 125 }))).toEqual({
      v: 3,
      appearance: "light",
      fonts: [1],
      zoom: 125,
    });
    expect(JSON.parse(mergePrefs(null, { appearance: "dark" }))).toEqual({
      v: 1,
      appearance: "dark",
    });
  });
});

function store(stored: string | null = null, options: { fail?: boolean } = {}) {
  const log: string[] = [];
  const written: string[] = [];
  const applied: Array<[DesktopPrefs, DesktopPrefs | null]> = [];
  const broadcast: DesktopPrefs[] = [];
  let release: (value: string | null) => void = () => {};
  const read = new Promise<string | null>((resolve) => {
    release = resolve;
  });
  const prefs = new PrefsStore({
    read: () => read,
    write: async (json) => {
      if (options.fail) throw new Error("read-only");
      written.push(json);
    },
    apply: (next, previous) => applied.push([next, previous]),
    broadcast: (next) => broadcast.push(next),
    log: (event) => log.push(event),
  });
  return {
    prefs,
    log,
    written,
    applied,
    broadcast,
    ready: () => release(stored),
  };
}

describe("PrefsStore", () => {
  test("load applies what is stored and tells windows that differ", async () => {
    const s = store(JSON.stringify({ v: 1, appearance: "dark", zoom: 125 }));
    s.ready();
    const loaded = await s.prefs.load();
    expect(loaded).toEqual({ ...DEFAULT_PREFS, appearance: "dark", zoom: 125 });
    expect(s.applied).toEqual([[loaded, null]]);
    expect(s.broadcast).toEqual([loaded]);
    expect(s.written).toEqual([]);
  });

  test("a change applies, broadcasts and is written, in order", async () => {
    const s = store();
    s.ready();
    await s.prefs.load();
    await Promise.all([
      s.prefs.set({ zoom: 150 }),
      s.prefs.set({ appearance: "light" }),
    ]);
    expect(s.prefs.get()).toEqual({
      ...DEFAULT_PREFS,
      zoom: 150,
      appearance: "light",
    });
    expect(s.written.map((json) => JSON.parse(json))).toEqual([
      { v: 1, zoom: 150 },
      { v: 1, zoom: 150, appearance: "light" },
    ]);
    expect(s.broadcast.at(-1)?.appearance).toBe("light");
  });

  test("a change before storage answers wins and is written on load", async () => {
    const s = store(JSON.stringify({ v: 1, appearance: "dark", zoom: 90 }));
    await s.prefs.set({ zoom: 200 });
    expect(s.prefs.get().zoom).toBe(200);
    expect(s.written).toEqual([]);
    s.ready();
    await s.prefs.load();
    expect(s.prefs.get()).toEqual({
      ...DEFAULT_PREFS,
      appearance: "dark",
      zoom: 200,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(JSON.parse(s.written[0])).toEqual({
      v: 1,
      appearance: "dark",
      zoom: 200,
    });
  });

  test("a failed write keeps the change for this run and is logged", async () => {
    const s = store(null, { fail: true });
    s.ready();
    await s.prefs.load();
    const after = await s.prefs.set({ appearance: "dark" });
    expect(after.appearance).toBe("dark");
    expect(s.log).toEqual(["prefs_write_failed"]);
  });
});

describe("Settings channels", () => {
  test("prefs.set takes a validated patch, never unknown keys", () => {
    const guard = calls["prefs.set"].req;
    expect(guard({})).toBe(true);
    expect(guard({ appearance: "dark", zoom: 175 })).toBe(true);
    expect(guard({ settingsPane: "storage" })).toBe(true);
    expect(guard({ zoom: 50 })).toBe(false);
    expect(guard({ zoom: "100" })).toBe(false);
    expect(guard({ appearance: "sepia" })).toBe(false);
    expect(guard({ backupFolder: "/tmp" })).toBe(false);
  });

  test("no Settings call takes a path", () => {
    expect(calls["backup.showSnapshots"].req({})).toBe(true);
    expect(calls["backup.showSnapshots"].req({ path: "/" })).toBe(false);
    expect(calls["settings.open"].req({ pane: "page" })).toBe(true);
    expect(calls["settings.open"].req({ pane: "updates" })).toBe(true);
    expect(calls["settings.open"].req({ pane: "network" })).toBe(false);
  });

  test("events carry whole, valid preferences", () => {
    expect(events["prefs.changed"](DEFAULT_PREFS)).toBe(true);
    expect(events["prefs.changed"]({ ...DEFAULT_PREFS, zoom: 3 })).toBe(false);
    expect(events["settings.pane"]({ pane: "about" })).toBe(true);
  });

  test("the Settings window may call only its own channels", () => {
    for (const channel of SETTINGS_WINDOW_CHANNELS)
      expect(CALL_CHANNELS).toContain(channel as (typeof CALL_CHANNELS)[0]);
    for (const channel of [
      "prefs.get",
      "prefs.set",
      "backup.now",
      "app.hello",
      "shell.openLink",
      "shell.reveal",
    ])
      expect(channelAllowed("settings", channel)).toBe(true);
    for (const channel of [
      "doc.open",
      "doc.append",
      "index.sidebar",
      "index.trashDoc",
      "app.openWindow",
      "app.menuState",
    ])
      expect(channelAllowed("settings", channel)).toBe(false);
    // A document window gets every channel but the Settings window's own
    // and the consent window's (P4.4a).
    const settingsOnly = [
      "backup.status",
      "backup.now",
      "backup.showSnapshots",
      "app.about",
      "update.status",
      "update.check",
      "update.download",
      "update.openDownloadPage",
      "app.whatsNew",
      // Settings › Page "Reset them" (preferences §5.8).
      "view.widthCount",
      "view.resetWidths",
      "view.undoResetWidths",
      "backup.chooseFolder",
      "backup.showFolder",
      "backup.restore",
      "backup.exportAll",
      "backup.exportStatus",
      "backup.exportCancel",
      "backup.showExport",
      "backup.releaseHeld",
    ];
    for (const channel of CALL_CHANNELS)
      expect(channelAllowed("document", channel)).toBe(
        !settingsOnly.includes(channel) && !channel.startsWith("consent."),
      );
  });

  test("handlers forward to main's services, or fail without them", async () => {
    const opened: unknown[] = [];
    let cancels = 0;
    const base = {
      registry: new OpenDocRegistry(),
      call: (async () => null) as never,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "b",
    };
    const without = createDocHandlers(base);
    expect(await without.handlers["prefs.get"](1, {})).toEqual({
      ok: false,
      error: { code: "library_unavailable", retryable: true },
    });
    const handlers = createDocHandlers({
      ...base,
      settings: {
        getPrefs: () => DEFAULT_PREFS,
        setPrefs: async (patch) => parsePrefs(mergePrefs(null, patch)),
        openSettings: (pane) => opened.push(pane),
        backupStatus: async () => {
          throw Object.assign(new Error("x"), { code: "library_read_only" });
        },
        backupNow: async () => ({ started: true }),
        showSnapshots: async () => true,
        chooseBackupFolder: async () => ({
          changed: false,
          problem: "library",
        }),
        showBackupFolder: async () => false,
        restoreFromBackup: async () => ({ picked: false }),
        exportAll: async () => ({ started: false, problem: "library" }),
        exportStatus: () => ({
          running: false,
          done: 0,
          total: 0,
          folder: null,
          result: null,
        }),
        cancelExport: () => {
          cancels += 1;
        },
        showExport: async () => false,
        releaseHeldBackups: async () => true,
        about: async () => ({
          version: "1",
          electron: "e",
          chrome: "c",
          node: "n",
          formatVersion: 2,
        }),
        openWhatsNew: () => opened.push("whatsNew"),
      },
    }).handlers;
    expect(await handlers["prefs.set"](1, { zoom: 110 })).toEqual({
      ok: true,
      value: { ...DEFAULT_PREFS, zoom: 110 },
    });
    expect((await handlers["prefs.set"](1, { zoom: 111 })).ok).toBe(false);
    expect(await handlers["settings.open"](1, { pane: "page" })).toEqual({
      ok: true,
      value: null,
    });
    expect(opened).toEqual(["page"]);
    expect(await handlers["app.whatsNew"](1, {})).toEqual({
      ok: true,
      value: null,
    });
    expect(await handlers["app.whatsNew"](1, { extra: 1 })).toMatchObject({
      ok: false,
    });
    expect(opened).toEqual(["page", "whatsNew"]);
    expect(await handlers["backup.status"](1, {})).toMatchObject({
      ok: false,
      error: { code: "library_read_only" },
    });
    expect(await handlers["backup.now"](1, {})).toEqual({
      ok: true,
      value: { started: true },
    });
    expect(await handlers["backup.chooseFolder"](1, {})).toEqual({
      ok: true,
      value: { changed: false, problem: "library" },
    });
    // The picker takes no path from the page.
    expect(
      (await handlers["backup.chooseFolder"](1, { path: "/tmp" })).ok,
    ).toBe(false);
    expect(await handlers["backup.restore"](1, {})).toEqual({
      ok: true,
      value: { picked: false },
    });
    // No path from the page: the picker is main's.
    expect(
      (await handlers["backup.restore"](1, { paths: ["/etc/passwd"] })).ok,
    ).toBe(false);
    expect(await handlers["backup.exportAll"](1, {})).toEqual({
      ok: true,
      value: { started: false, problem: "library" },
    });
    expect((await handlers["backup.exportAll"](1, { to: "/tmp" })).ok).toBe(
      false,
    );
    expect(await handlers["backup.exportStatus"](1, {})).toMatchObject({
      ok: true,
      value: { running: false, result: null },
    });
    await handlers["backup.exportCancel"](1, {});
    expect(cancels).toBe(1);
    expect(await handlers["backup.showFolder"](1, {})).toEqual({
      ok: true,
      value: { opened: false },
    });
  });
});

describe("displayPath", () => {
  test("shows the home folder as ~", () => {
    expect(displayPath("/Users/a/Library/TinyDocy", "/Users/a")).toBe(
      "~/Library/TinyDocy",
    );
    expect(displayPath("/Users/a", "/Users/a")).toBe("~");
    expect(displayPath("/Users/ab/x", "/Users/a")).toBe("/Users/ab/x");
  });
});
