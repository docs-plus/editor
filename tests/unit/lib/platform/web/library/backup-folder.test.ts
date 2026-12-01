/**
 * W8: the backup folder (web library §6.3) over an in-memory folder
 * handle: choosing a folder and its conflict guard, permission states,
 * the first mirror (everything) and later ones (only changed documents,
 * images once), and a failing folder.
 */
import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import {
  BACKUP_FOLDER_META_KEY,
  chooseFolder,
  directoryPicker,
  type FileHandleLike,
  FOLDER_MARKER_NAME,
  type FolderHandle,
  type FolderRecord,
  type FolderRecordStore,
  folderStatus,
  metaFolderStore,
  mirrorToFolder,
  reconnectFolder,
} from "@/lib/platform/web/library/backup-folder";
import { readReminderMeta } from "@/lib/platform/web/library/backup-reminders";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { webStoresFromLibraryJson } from "@/lib/platform/web/library/library-json";
import { type DocRow, STORES } from "@/lib/platform/web/library/library-schema";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

const LIBRARY_ID = richLibraryJson().library_id;
const NOW = Date.UTC(2026, 11, 1, 12);

type Permission = "granted" | "denied" | "prompt";

/** A folder in memory: files by name, subfolders, writes by path. */
type MemFolder = FolderHandle & {
  files: Map<string, Uint8Array>;
  dirs: Map<string, MemFolder>;
  permission: Permission;
  /** Every completed write, as a path from the root. */
  log: string[];
  failWrites: boolean;
};

const notFound = () => new DOMException("not found", "NotFoundError");

function memFolder(name: string, root?: MemFolder, prefix = ""): MemFolder {
  const files = new Map<string, Uint8Array>();
  const dirs = new Map<string, MemFolder>();
  const folder: MemFolder = {
    name,
    files,
    dirs,
    permission: "granted" as Permission,
    log: [] as string[],
    failWrites: false,
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      let dir = dirs.get(child);
      if (!dir) {
        if (!options?.create) throw notFound();
        dir = memFolder(child, root ?? folder, `${prefix}${child}/`);
        dirs.set(child, dir);
      }
      return dir;
    },
    async getFileHandle(
      file: string,
      options?: { create?: boolean },
    ): Promise<FileHandleLike> {
      if (!files.has(file) && !options?.create) throw notFound();
      const top = root ?? folder;
      return {
        getFile: async () => {
          const bytes = files.get(file) ?? new Uint8Array();
          return {
            size: bytes.byteLength,
            text: async () => new TextDecoder().decode(bytes),
          };
        },
        createWritable: async () => {
          let pending: Uint8Array | null = null;
          return {
            write: async (data: Uint8Array | string) => {
              if (top.failWrites)
                throw new DOMException("full", "QuotaExceededError");
              pending =
                typeof data === "string"
                  ? new TextEncoder().encode(data)
                  : data;
            },
            close: async () => {
              if (pending) files.set(file, pending);
              top.log.push(`${prefix}${file}`);
            },
            abort: async () => {},
          };
        },
      };
    },
    async queryPermission() {
      return (root ?? folder).permission;
    },
    async requestPermission() {
      (root ?? folder).permission = "granted";
      return "granted" as Permission;
    },
  };
  return folder;
}

function memStore(): FolderRecordStore & { record: FolderRecord | null } {
  const store = {
    record: null as FolderRecord | null,
    get: async () => store.record,
    set: async (record: FolderRecord | null) => {
      store.record = record;
    },
  };
  return store;
}

function textDoc(title: string, body: string) {
  return jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
      { type: "paragraph", content: [{ type: "text", text: body }] },
    ],
  });
}

const libraries: LibraryDb[] = [];
afterEach(() => {
  for (const library of libraries.splice(0)) library.close();
});

async function setup() {
  const browser = createFakeBrowser();
  const library = await browser.open();
  libraries.push(library);
  await putWebStores(library, webStoresFromLibraryJson(richLibraryJson()));
  const docs = new IdbDocStore({ library });
  await docs.load("doc-1");
  await docs.append("doc-1", {
    origin: "local",
    update: Y.encodeStateAsUpdate(textDoc("Q4 plan", "Ship the library.")),
  });
  await docs.flush?.();
  const blobs = new IdbBlobStore({ library, keyRange: browser.keyRange });
  await blobs.put("doc-1", contractImage(1), "image/png");
  return { library };
}

async function connected(folder = memFolder("Backups")) {
  const store = memStore();
  const result = await chooseFolder({
    store,
    picker: async () => folder,
    libraryId: LIBRARY_ID,
  });
  return { folder, store, result };
}

function setModified(library: LibraryDb, id: string, at: number) {
  return library.run<void>(
    [STORES.docs],
    "readwrite",
    "strict",
    (tx, { done, guard }) => {
      const docs = tx.objectStore(STORES.docs);
      const row = docs.get(id);
      row.onsuccess = guard(() => {
        docs.put({ ...(row.result as DocRow), modified_at: at });
        done(undefined);
      });
    },
  );
}

describe("choosing a folder", () => {
  it("is offered only where the browser has a folder picker", () => {
    expect(directoryPicker({})).toBeNull();
    const host = { showDirectoryPicker: async () => memFolder("x") };
    expect(directoryPicker(host)).toBeFunction();
  });

  it("writes the marker and remembers the folder", async () => {
    const { folder, store, result } = await connected();
    expect(result).toBe("connected");
    expect(
      JSON.parse(
        new TextDecoder().decode(folder.files.get(FOLDER_MARKER_NAME)),
      ),
    ).toEqual({ library_id: LIBRARY_ID });
    expect(store.record?.name).toBe("Backups");
    expect(await folderStatus(store)).toEqual({
      kind: "connected",
      name: "Backups",
      lastOkAt: null,
    });
  });

  it("refuses another library's folder and keeps the current one", async () => {
    const foreign = memFolder("Desktop backups");
    foreign.files.set(
      FOLDER_MARKER_NAME,
      new TextEncoder().encode('{"library_id":"someone-else"}'),
    );
    const { store } = await connected();
    const result = await chooseFolder({
      store,
      picker: async () => foreign,
      libraryId: LIBRARY_ID,
    });
    expect(result).toBe("other_library");
    expect(store.record?.name).toBe("Backups");
    // An unreadable marker counts as another library's.
    const garbled = memFolder("Garbled");
    garbled.files.set(FOLDER_MARKER_NAME, new TextEncoder().encode("{"));
    expect(
      await chooseFolder({
        store,
        picker: async () => garbled,
        libraryId: LIBRARY_ID,
      }),
    ).toBe("other_library");
  });

  it("a cancelled picker changes nothing", async () => {
    const store = memStore();
    const result = await chooseFolder({
      store,
      picker: async () => {
        throw new DOMException("cancelled", "AbortError");
      },
      libraryId: LIBRARY_ID,
    });
    expect(result).toBe("cancelled");
    expect(store.record).toBeNull();
  });
});

describe("permission", () => {
  it("prompt needs Reconnect, which asks from the click", async () => {
    const { folder, store } = await connected();
    folder.permission = "prompt";
    expect(await folderStatus(store)).toEqual({
      kind: "needs_permission",
      name: "Backups",
    });
    expect(await reconnectFolder(store)).toBe(true);
    expect((await folderStatus(store)).kind).toBe("connected");
  });

  it("a mirror without permission writes nothing", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.permission = "prompt";
    folder.log.length = 0;
    expect(
      await mirrorToFolder({ library, store, locks: new FakeLocks() }),
    ).toEqual({ ran: false, reason: "permission" });
    expect(folder.log).toEqual([]);
  });
});

describe("mirroring", () => {
  it("writes everything first, then only changed documents; images once", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.log.length = 0;
    const first = await mirrorToFolder({
      library,
      store,
      locks: new FakeLocks(),
      now: () => NOW,
    });
    expect(first).toMatchObject({ ran: true, ok: true });
    expect(folder.log[0]).toBe("library.json");
    const tinydocs = folder.log.filter((path) => path.endsWith(".tinydoc"));
    expect(tinydocs.length).toBeGreaterThan(1);
    expect(folder.log.some((path) => path.startsWith("assets/"))).toBe(true);
    expect(store.record?.lastOkAt).toBe(NOW);
    // The first mirror is a full backup: the reminder clock moves.
    expect((await readReminderMeta(library)).lastFullExportAt).toBe(NOW);

    await setModified(library, "doc-1", NOW + 1_000);
    folder.log.length = 0;
    const second = await mirrorToFolder({
      library,
      store,
      locks: new FakeLocks(),
      now: () => NOW + 60_000,
    });
    expect(second).toEqual({ ran: true, ok: true, written: 1 });
    expect(folder.log[0]).toBe("library.json");
    const rest = folder.log.slice(1);
    expect(rest).toHaveLength(2);
    expect(rest.every((path) => /doc-1|Q4 plan|Document 1/.test(path))).toBe(
      true,
    );
    // Not a full backup: the reminder clock stays.
    expect((await readReminderMeta(library)).lastFullExportAt).toBe(NOW);
  });

  it("only one tab mirrors at a time", async () => {
    const { library } = await setup();
    const { store } = await connected();
    const locks = new FakeLocks();
    await locks.request(
      "tinydocy-lib/maintenance",
      { ifAvailable: true },
      async () => {
        expect(await mirrorToFolder({ library, store, locks })).toEqual({
          ran: false,
          reason: "busy",
        });
      },
    );
  });

  it("a failed write marks the folder failing until a mirror works", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.failWrites = true;
    expect(
      await mirrorToFolder({ library, store, locks: new FakeLocks() }),
    ).toEqual({ ran: true, ok: false });
    expect(await folderStatus(store)).toEqual({
      kind: "failing",
      name: "Backups",
    });
    folder.failWrites = false;
    await mirrorToFolder({ library, store, locks: new FakeLocks() });
    expect((await folderStatus(store)).kind).toBe("connected");
  });

  it("a folder whose marker now names another library is failing", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.files.set(
      FOLDER_MARKER_NAME,
      new TextEncoder().encode('{"library_id":"someone-else"}'),
    );
    expect(
      await mirrorToFolder({ library, store, locks: new FakeLocks() }),
    ).toEqual({ ran: true, ok: false });
  });
});

describe("the record in meta", () => {
  it("stores and clears a structured-cloneable record", async () => {
    const { library } = await setup();
    const store = metaFolderStore(library);
    expect(await store.get()).toBeNull();
    // fake-indexeddb clones like a browser: a plain object stands in for
    // the handle, which a real browser clones as a handle.
    const handle = { name: "Backups" } as unknown as FolderHandle;
    await store.set({ handle, name: "Backups", lastOkAt: 5, failed: false });
    expect(await store.get()).toMatchObject({ name: "Backups", lastOkAt: 5 });
    await store.set(null);
    expect(await store.get()).toBeNull();
    expect(BACKUP_FOLDER_META_KEY).toBe("backup_folder");
  });
});
