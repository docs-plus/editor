import { afterEach, describe, expect, it } from "bun:test";

import { deleteLibrary } from "@/lib/platform/web/library/delete-library";
import { EVICTION_MARKER_KEY } from "@/lib/platform/web/library/eviction";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import {
  cantSaveCopy,
  countChangedSince,
  DELETE_CONFIRM_DELAY_MS,
  deleteLibraryCopy,
  FOLDER_COPY,
  MAIN_AREA_COPY,
  mainAreaState,
  reminderCardCopy,
  type StorageCardInput,
  storageAlmostFullCopy,
  storageCard,
  usageLine,
} from "@/lib/platform/web/library/storage-states";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";

const MB = 1024 * 1024;

describe("main area state (§9)", () => {
  const base = {
    enabled: true,
    available: true,
    documentCount: 0,
    marker: null,
    sentinel: "lib-1",
    engine: "chromium" as const,
    standalone: false,
  };

  it("picks off, unavailable, documents, removed, installed Safari and first run in that order", () => {
    expect(mainAreaState({ ...base, enabled: false })).toBe("library_off");
    expect(mainAreaState({ ...base, available: false })).toBe(
      "library_unavailable",
    );
    expect(mainAreaState({ ...base, documentCount: 2, marker: "old" })).toBe(
      "documents",
    );
    // The marker names a library the database no longer holds.
    expect(mainAreaState({ ...base, marker: "lib-0" })).toBe("library_removed");
    expect(mainAreaState({ ...base, marker: "lib-1" })).toBe("first_run");
    expect(mainAreaState({ ...base, engine: "webkit", standalone: true })).toBe(
      "installed_safari_empty",
    );
    expect(mainAreaState(base)).toBe("first_run");
  });

  it("has the §9 copy and actions", () => {
    expect(MAIN_AREA_COPY.library_removed.actions).toEqual([
      "import_backup",
      "start_empty",
    ]);
    expect(MAIN_AREA_COPY.first_run.title).toBe("My documents");
    expect(MAIN_AREA_COPY.first_run.link).toEqual({
      label: "Try the public Playground",
      action: "open_sandbox",
    });
    expect(MAIN_AREA_COPY.library_unavailable.lines[0]).toContain(
      "The public sandbox still works.",
    );
  });
});

describe("storage card (§9)", () => {
  const card = (over: Partial<StorageCardInput> = {}) =>
    storageCard({
      engine: "chromium",
      standalone: false,
      persisted: false,
      persistRefused: false,
      usage: 12 * MB,
      canPickFolder: true,
      ...over,
    });

  it("is honest about persistence, with usage and the private-window line", () => {
    const persistent = card({ persisted: true });
    expect(persistent.variant).toBe("persistent");
    expect(persistent.lines).toEqual([
      "Your browser has agreed to keep these documents unless you clear this site's data. A backup still protects you if this device is lost.",
      "About 12 MB used.",
      "In a private window, everything here is deleted when you close the window.",
    ]);
    expect(persistent.actions).toEqual(["export_all", "back_up_to_folder"]);

    const loose = card();
    expect(loose.variant).toBe("not_persistent");
    expect(loose.actions).toEqual([
      "keep_my_documents",
      "export_all",
      "back_up_to_folder",
    ]);
    expect(card({ persistRefused: true })).toMatchObject({
      variant: "refused",
      actions: ["export_all"],
    });
  });

  it("offers a backup folder only where the browser can pick one", () => {
    expect(card({ canPickFolder: false }).actions).not.toContain(
      "back_up_to_folder",
    );
  });

  it("warns a Safari tab about the 7-day cap whatever persisted() says, but not the installed app", () => {
    expect(card({ engine: "webkit", persisted: true })).toMatchObject({
      variant: "safari",
      actions: ["export_all", "how_to_install"],
    });
    expect(
      card({ engine: "webkit", standalone: true, persisted: true }).variant,
    ).toBe("persistent");
  });

  it("rounds usage to what it can promise", () => {
    expect(usageLine(null)).toBeNull();
    expect(usageLine(300 * 1024)).toBe("Less than 1 MB used.");
    expect(usageLine(12.6 * MB)).toBe("About 13 MB used.");
    expect(usageLine(1536 * MB)).toBe("About 1.5 GB used.");
    expect(card({ usage: null }).lines).toHaveLength(2);
  });
});

describe("banners and dialogs (§9, §6.5)", () => {
  it("says why saving stopped", () => {
    expect(cantSaveCopy("quota_exceeded").lines[0]).toContain(
      "(storage is full)",
    );
    expect(cantSaveCopy("io_error").lines[0]).toContain(
      "(the browser refused to save)",
    );
    expect(cantSaveCopy("io_error").actions).toEqual([
      "export_all",
      "empty_trash",
      "try_again",
    ]);
  });

  it("says how much space is left", () => {
    expect(storageAlmostFullCopy(40.7 * MB).lines[0]).toBe(
      "This browser is almost out of space for TinyDocy (about 40 MB left). Export a backup and remove documents you don't need.",
    );
  });

  it("words the reminder card", () => {
    expect(
      reminderCardCopy({
        changed: 4,
        lastExportAt: Date.UTC(2026, 10, 2, 12),
        offerDontRemind: false,
        locale: "en-GB",
      }),
    ).toEqual({
      title: "Back up your documents",
      lines: ["You changed 4 documents since your last backup on 2 Nov."],
      actions: ["export_all", "remind_in_a_week"],
    });
    expect(
      reminderCardCopy({
        changed: 1,
        lastExportAt: null,
        offerDontRemind: true,
      }).lines[0],
    ).toBe("You changed 1 document since you started.");
  });

  it("words the folder states and the delete dialog", () => {
    expect(FOLDER_COPY.failing("TinyDocy Backups").lines[0]).toBe(
      'Backups aren\'t being written to "TinyDocy Backups". Your documents are still in this browser.',
    );
    expect(deleteLibraryCopy(0)).toEqual({
      lines: [
        "Delete the library stored in this browser? This can't be undone.",
      ],
      actions: [],
    });
    expect(deleteLibraryCopy(120).lines[0]).toBe(
      "Delete all 120 documents stored in this browser? This can't be undone. Export a backup first if you might need them.",
    );
    expect(DELETE_CONFIRM_DELAY_MS).toBe(2000);
  });
});

describe("library queries and Delete my library", () => {
  const open: LibraryDb[] = [];
  afterEach(() => {
    for (const library of open.splice(0)) library.close();
  });

  it("counts documents changed since the last backup", async () => {
    const browser = createFakeBrowser();
    const library = await browser.open();
    open.push(library);
    await createLibraryDoc(library, { id: "a" }, 100);
    await createLibraryDoc(library, { id: "b" }, 200);
    await createLibraryDoc(library, { id: "c" }, 300);
    expect(await countChangedSince(library, null, browser.keyRange)).toBe(3);
    expect(await countChangedSince(library, 200, browser.keyRange)).toBe(1);
  });

  function markerStore(initial: string | null) {
    const values = new Map<string, string>();
    if (initial !== null) values.set(EVICTION_MARKER_KEY, initial);
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  it("deletes the database and its marker; another tab closes and hears library_deleted", async () => {
    const browser = createFakeBrowser();
    const mine = await browser.open();
    const events: string[] = [];
    let hookRan = false;
    const other = await browser.open({ onEvent: (e) => events.push(e) });
    other.addCloseHook(async () => {
      hookRan = true;
    });
    await createLibraryDoc(mine, { id: "a" });
    const marker = markerStore("lib-1");
    let blocked = 0;
    mine.close();
    const result = await deleteLibrary({
      factory: browser.factory,
      markerKey: EVICTION_MARKER_KEY,
      markerStorage: marker,
      onBlocked: () => {
        blocked += 1;
      },
    });
    expect(result).toBe("deleted");
    expect(marker.values.size).toBe(0);
    expect(other.closed).toBe(true);
    // Not "updated in another tab": nothing is drained into a deleted library.
    expect(events).toEqual(["library_deleted"]);
    expect(hookRan).toBe(false);
    expect(blocked).toBe(0);
    const fresh = await browser.open();
    open.push(fresh);
    expect(await countChangedSince(fresh, null, browser.keyRange)).toBe(0);
  });

  it("puts the marker back when the delete fails", async () => {
    const marker = markerStore("lib-1");
    const failing = {
      deleteDatabase: () => {
        const request = {} as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.(new Event("error")));
        return request;
      },
    } as unknown as IDBFactory;
    expect(
      await deleteLibrary({
        factory: failing,
        markerKey: EVICTION_MARKER_KEY,
        markerStorage: marker,
      }),
    ).toBe("failed");
    expect(marker.values.get(EVICTION_MARKER_KEY)).toBe("lib-1");
    const throwing = {
      deleteDatabase: () => {
        throw new Error("no");
      },
    } as unknown as IDBFactory;
    expect(
      await deleteLibrary({
        factory: throwing,
        markerKey: EVICTION_MARKER_KEY,
        markerStorage: marker,
      }),
    ).toBe("failed");
    expect(marker.values.get(EVICTION_MARKER_KEY)).toBe("lib-1");
  });
});
