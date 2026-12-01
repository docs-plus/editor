/**
 * W8: the backup folder (web library §6.3) over an in-memory folder
 * handle: choosing a folder and its conflict guard, permission, the first
 * mirror and later ones (changed documents, moved files, images once,
 * nothing at all when nothing changed, `library.json` last), the round
 * trip through Import after a move, Trash, restore and folder rename, the
 * maintenance lock, a choice saved during a mirror, and a failing folder.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import type { Converter } from "@/lib/import/convert-client";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { convertImportFile } from "@/lib/import/single-file";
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
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import {
  type ImportFile,
  importIntoLibrary,
} from "@/lib/platform/web/library/import-library";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  readWebLibraryStores,
  webStoresFromLibraryJson,
} from "@/lib/platform/web/library/library-json";
import { STORES } from "@/lib/platform/web/library/library-schema";
import { MAINTENANCE_LOCK } from "@/lib/platform/web/library/web-lease";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

const NOW = Date.UTC(2026, 11, 1, 12);

/** The rich fixture at this build's document schema (its own is made up). */
function fixtureJson() {
  const json = richLibraryJson();
  for (const doc of json.docs) doc.schema = DOC_SCHEMA;
  return json;
}
const LIBRARY_ID = fixtureJson().library_id;

type Permission = "granted" | "denied" | "prompt";

/** A folder in memory: files by name, subfolders, and a write log. */
type MemFolder = FolderHandle & {
  files: Map<string, Uint8Array>;
  dirs: Map<string, MemFolder>;
  permission: Permission;
  /** Every completed write and removal, as paths from the root. */
  log: string[];
  failWrites: boolean;
  /** Runs before each write completes (a test's hook). */
  onWrite: (() => Promise<void>) | null;
};

const notFound = () => new DOMException("not found", "NotFoundError");

/**
 * `caseless` behaves like macOS and Windows: names match whatever their
 * case, and an entry keeps the case it was created with.
 */
function memFolder(
  name: string,
  root?: MemFolder,
  prefix = "",
  caseless = false,
): MemFolder {
  const files = new Map<string, Uint8Array>();
  const dirs = new Map<string, MemFolder>();
  const top = () => root ?? folder;
  /** The entry's own name in `map`, or `wanted` when there's none. */
  const actual = <T>(map: Map<string, T>, wanted: string): string =>
    caseless
      ? ([...map.keys()].find(
          (key) => key.toLowerCase() === wanted.toLowerCase(),
        ) ?? wanted)
      : wanted;
  const folder: MemFolder = {
    name,
    files,
    dirs,
    permission: "granted",
    log: [],
    failWrites: false,
    onWrite: null,
    async getDirectoryHandle(wanted: string, options?: { create?: boolean }) {
      const child = actual(dirs, wanted);
      let dir = dirs.get(child);
      if (!dir) {
        if (!options?.create) throw notFound();
        dir = memFolder(child, top(), `${prefix}${child}/`, caseless);
        dirs.set(child, dir);
      }
      return dir;
    },
    async getFileHandle(
      wanted: string,
      options?: { create?: boolean },
    ): Promise<FileHandleLike> {
      const file = actual(files, wanted);
      if (!files.has(file) && !options?.create) throw notFound();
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
              if (top().failWrites)
                throw new DOMException("full", "QuotaExceededError");
              pending =
                typeof data === "string"
                  ? new TextEncoder().encode(data)
                  : data;
            },
            close: async () => {
              await top().onWrite?.();
              if (pending) files.set(file, pending);
              top().log.push(`${prefix}${file}`);
            },
            abort: async () => {},
          };
        },
      };
    },
    async removeEntry(wanted: string) {
      const entry = actual(files, wanted);
      if (!files.delete(entry) && !dirs.delete(actual(dirs, wanted)))
        throw notFound();
      top().log.push(`-${prefix}${entry}`);
    },
    async *keys() {
      yield* files.keys();
      yield* dirs.keys();
    },
    async isSameEntry(other: FolderHandle) {
      return other === folder;
    },
    async queryPermission() {
      return top().permission;
    },
    async requestPermission() {
      top().permission = "granted";
      return "granted";
    },
  };
  return folder;
}

/** Every file under `folder`, as paths. */
function allFiles(folder: MemFolder, prefix = ""): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [name, data] of folder.files) out.set(`${prefix}${name}`, data);
  for (const [name, dir] of folder.dirs)
    for (const [path, data] of allFiles(dir, `${prefix}${name}/`))
      out.set(path, data);
  return out;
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
  await putWebStores(library, webStoresFromLibraryJson(fixtureJson()));
  // The test's clock, not the wall clock: a mirror compares `modified_at`
  // with the last run's start.
  const docs = new IdbDocStore({ library, now: () => clock });
  await docs.load("doc-1");
  await docs.append("doc-1", {
    origin: "local",
    update: Y.encodeStateAsUpdate(textDoc("Q4 plan", "Ship the library.")),
  });
  await docs.flush?.();
  const blobs = new IdbBlobStore({ library, keyRange: browser.keyRange });
  await blobs.put("doc-1", contractImage(1), "image/png");
  return { library, browser };
}

async function connected(folder = memFolder("Backups")) {
  const store = memStore();
  const result = await chooseFolder({
    store,
    picking: Promise.resolve(folder),
    libraryId: LIBRARY_ID,
    locks: new FakeLocks(),
  });
  folder.log.length = 0;
  return { folder, store, result };
}

/** Changes one row of `name`, as the library's actions do. */
function patchRow(
  library: LibraryDb,
  name: (typeof STORES)[keyof typeof STORES],
  id: string,
  patch: Record<string, unknown>,
) {
  return library.run<void>(
    [name],
    "readwrite",
    "strict",
    (tx, { done, guard }) => {
      const rows = tx.objectStore(name);
      const row = rows.get(id);
      row.onsuccess = guard(() => {
        rows.put({ ...(row.result as object), ...patch });
        done(undefined);
      });
    },
  );
}

let clock = NOW;
const mirror = (library: LibraryDb, store: FolderRecordStore) =>
  mirrorToFolder({
    library,
    store,
    locks: new FakeLocks(),
    now: () => (clock += 60_000),
  });

/** `library.json`'s files are all in the folder (what Import needs). */
function listedFilesExist(folder: MemFolder, caseless = false): void {
  const files = allFiles(folder);
  const key = (path: string) => (caseless ? path.toLowerCase() : path);
  const paths = new Set([...files.keys()].map(key));
  const json = JSON.parse(
    new TextDecoder().decode(files.get("library.json")),
  ) as { docs: { id: string; file: string }[] };
  for (const doc of json.docs) expect(paths.has(key(doc.file))).toBe(true);
}

/**
 * The import engine's dependencies (IM4). A restore with `library.json`
 * never reaches the sanitiser or the image pipeline, so they stand in.
 */
const engineDeps = {
  converter: {
    convert: async (name: string, bytes: Uint8Array) =>
      convertImportFile(name, bytes),
    convertDocument: async (name: string, bytes: Uint8Array) =>
      convertDocumentAsync(name, bytes),
    encodeDocument: async (json: JSONContent, title: string) =>
      encodeDraftJson(json, title),
  } satisfies Pick<Converter, "convert" | "convertDocument" | "encodeDocument">,
  htmlToBlocks: () => [],
  prepareImage: async () => "data:image/png;base64,iVBORw0KGgo=",
};

/** Imports every file of `folder` into an empty library: the doc ids back. */
async function importFolder(
  folder: MemFolder,
  keyRange: typeof IDBKeyRange,
): Promise<{ failed: unknown[]; ids: string[] }> {
  const fresh = await createFakeBrowser().open();
  libraries.push(fresh);
  const files: ImportFile[] = [...allFiles(folder)]
    .filter(([path]) => !path.startsWith("."))
    .map(([path, data]) => ({
      path: `Backups/${path}`,
      blob: new Blob([data as Uint8Array<ArrayBuffer>]),
    }));
  const report = await importIntoLibrary({
    library: fresh,
    blobs: new IdbBlobStore({ library: fresh, keyRange }),
    files,
    ...engineDeps,
    now: () => clock,
  });
  const back = await readWebLibraryStores(fresh);
  return { failed: report.failed, ids: back.docs.map((doc) => doc.id).sort() };
}

describe("choosing a folder", () => {
  it("is offered only where the browser has a folder picker", () => {
    expect(directoryPicker({})).toBeNull();
    const host = { showDirectoryPicker: async () => memFolder("x") };
    expect(directoryPicker(host)).toBeFunction();
  });

  it("writes the marker and remembers the folder", async () => {
    const folder = memFolder("Backups");
    // Hidden files and the OS's own litter don't make it "not empty".
    for (const litter of [".DS_Store", "desktop.ini", "Thumbs.db", "Icon\r"])
      folder.files.set(litter, new Uint8Array(1));
    const { store, result } = await connected(folder);
    expect(result).toBe("connected");
    expect(
      JSON.parse(
        new TextDecoder().decode(folder.files.get(FOLDER_MARKER_NAME)),
      ),
    ).toEqual({ library_id: LIBRARY_ID });
    expect(await folderStatus(store)).toEqual({
      kind: "connected",
      name: "Backups",
      lastOkAt: null,
    });
  });

  it("refuses another library's folder, an unreadable marker, and a folder that isn't empty", async () => {
    const { store } = await connected();
    const pick = (folder: MemFolder) =>
      chooseFolder({
        store,
        picking: Promise.resolve(folder),
        libraryId: LIBRARY_ID,
        locks: null,
      });
    const foreign = memFolder("Other browser");
    foreign.files.set(
      FOLDER_MARKER_NAME,
      new TextEncoder().encode('{"library_id":"someone-else"}'),
    );
    expect(await pick(foreign)).toBe("other_library");
    const garbled = memFolder("Garbled");
    garbled.files.set(FOLDER_MARKER_NAME, new TextEncoder().encode("{"));
    expect(await pick(garbled)).toBe("other_library");
    // A desktop backup folder writes no marker: refused as not empty.
    const desktop = memFolder("TinyDocy Backups");
    desktop.files.set("library.json", new TextEncoder().encode("{}"));
    expect(await pick(desktop)).toBe("not_empty");
    expect(desktop.files.has(FOLDER_MARKER_NAME)).toBe(false);
    expect(store.record?.name).toBe("Backups");
  });

  it("a cancelled picker changes nothing", async () => {
    const store = memStore();
    const result = await chooseFolder({
      store,
      picking: Promise.reject(new DOMException("cancelled", "AbortError")),
      libraryId: LIBRARY_ID,
      locks: null,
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
    expect(
      await reconnectFolder(folder.requestPermission?.({ mode: "readwrite" })),
    ).toBe(true);
    expect((await folderStatus(store)).kind).toBe("connected");
  });

  it("a mirror without permission writes nothing", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.permission = "prompt";
    expect(await mirror(library, store)).toEqual({
      ran: false,
      reason: "permission",
    });
    expect(folder.log).toEqual([]);
  });
});

describe("mirroring", () => {
  it("writes everything first with library.json last, then only what changed", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    const first = await mirror(library, store);
    expect(first).toMatchObject({ ran: true, ok: true, skipped: false });
    expect(folder.log.at(-1)).toBe("library.json");
    expect(folder.log.some((path) => path.startsWith("assets/"))).toBe(true);
    listedFilesExist(folder);

    // Nothing changed: nothing is written, not even library.json.
    folder.log.length = 0;
    expect(await mirror(library, store)).toMatchObject({ skipped: true });
    expect(folder.log).toEqual([]);

    // One document changed: its two files, then library.json; the image
    // is already there and isn't read again.
    await patchRow(library, STORES.docs, "doc-1", { modified_at: clock + 1 });
    folder.log.length = 0;
    const third = await mirror(library, store);
    expect(third).toMatchObject({ written: 1, images: 0, removed: 0 });
    expect(folder.log).toHaveLength(3);
    expect(folder.log.at(-1)).toBe("library.json");
  });

  it("a tag change rewrites library.json alone", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    await mirror(library, store);
    await patchRow(library, STORES.folders, "f1", { sort: "title desc" });
    folder.log.length = 0;
    expect(await mirror(library, store)).toMatchObject({
      written: 0,
      skipped: false,
    });
    expect(folder.log).toEqual(["library.json"]);
  });

  it("after a move, Trash, restore and folder rename, Import brings every document back", async () => {
    const { library, browser } = await setup();
    const { folder, store } = await connected();
    await mirror(library, store);
    const stores = await readWebLibraryStores(library);
    const [moved, trashed] = stores.docs.filter((doc) => !doc.trashed_at);
    const restored = stores.docs.find((doc) => doc.trashed_at !== null);

    // None of these changes `modified_at`.
    await patchRow(library, STORES.docs, moved.id, { folder_id: null });
    await patchRow(library, STORES.docs, trashed.id, {
      trashed_at: clock,
      trash_group: "g1",
      trashed_from: trashed.folder_id,
    });
    if (restored)
      await patchRow(library, STORES.docs, restored.id, {
        trashed_at: null,
        trash_group: null,
        trashed_from: null,
      });
    await patchRow(library, STORES.folders, "f1", { name: "Renamed work" });
    folder.log.length = 0;
    const run = await mirror(library, store);
    expect(run).toMatchObject({ ok: true });
    expect((run as { removed: number }).removed).toBeGreaterThan(0);
    // library.json is the last write; the removals follow it.
    expect(folder.log.filter((entry) => !entry.startsWith("-")).at(-1)).toBe(
      "library.json",
    );
    listedFilesExist(folder);
    // Old files of moved documents are gone; only ours were removed.
    const paths = [...allFiles(folder).keys()];
    expect(paths.filter((path) => path.endsWith(".tinydoc"))).toHaveLength(
      stores.docs.length,
    );

    const fresh = await createFakeBrowser().open();
    libraries.push(fresh);
    const files: ImportFile[] = [...allFiles(folder)]
      .filter(([path]) => !path.startsWith("."))
      .map(([path, data]) => ({
        path: `Backups/${path}`,
        blob: new Blob([data as Uint8Array<ArrayBuffer>]),
      }));
    const report = await importIntoLibrary({
      library: fresh,
      blobs: new IdbBlobStore({ library: fresh, keyRange: browser.keyRange }),
      files,
      ...engineDeps,
      now: () => clock,
    });
    expect(report.failed).toEqual([]);
    const back = await readWebLibraryStores(fresh);
    expect(back.docs.map((doc) => doc.id).sort()).toEqual(
      stores.docs.map((doc) => doc.id).sort(),
    );
  });

  it("renames that change only capitals keep every file, on a case-insensitive disk", async () => {
    const { library, browser } = await setup();
    const { folder, store } = await connected(
      memFolder("Backups", undefined, "", true),
    );
    await patchRow(library, STORES.docs, "doc-1", { title: "notes" });
    await patchRow(library, STORES.folders, "f1", { name: "work" });
    await mirror(library, store);
    listedFilesExist(folder, true);

    await patchRow(library, STORES.docs, "doc-1", { title: "Notes" });
    await patchRow(library, STORES.folders, "f1", { name: "Work" });
    const run = await mirror(library, store);
    expect(run).toMatchObject({ ok: true });
    listedFilesExist(folder, true);
    // The document's own files are there, under its new name.
    const names = [...allFiles(folder).keys()];
    expect(names.some((path) => /\/Notes-[^/]+\.tinydoc$/.test(path))).toBe(
      true,
    );
    const stores = await readWebLibraryStores(library);
    const back = await importFolder(folder, browser.keyRange);
    expect(back.failed).toEqual([]);
    expect(back.ids).toEqual(stores.docs.map((doc) => doc.id).sort());
  });

  it("removes old files only after library.json stops listing them", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    await mirror(library, store);
    await patchRow(library, STORES.docs, "doc-1", { folder_id: null });
    folder.log.length = 0;
    await mirror(library, store);
    const json = folder.log.indexOf("library.json");
    const removals = folder.log
      .map((entry, index) => [entry, index] as const)
      .filter(([entry]) => entry.startsWith("-"));
    expect(removals.length).toBe(2);
    for (const [, index] of removals) expect(index).toBeGreaterThan(json);
  });

  it("only one tab mirrors at a time", async () => {
    const { library } = await setup();
    const { store } = await connected();
    const locks = new FakeLocks();
    await locks.request(MAINTENANCE_LOCK, { ifAvailable: true }, async () => {
      expect(await mirrorToFolder({ library, store, locks })).toEqual({
        ran: false,
        reason: "busy",
      });
    });
  });

  it("a folder chosen while a mirror runs stays chosen", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    const other = memFolder("New backups");
    let switched = false;
    folder.onWrite = async () => {
      if (switched) return;
      switched = true;
      // As "Choose another folder…" saving between two writes.
      await store.set({
        handle: other,
        name: "New backups",
        lastOkAt: null,
        paths: {},
        jsonHash: null,
        unreadable: [],
        failed: false,
      });
    };
    await mirror(library, store);
    expect(store.record?.name).toBe("New backups");
    expect(store.record?.lastOkAt).toBeNull();
  });

  it("a failed write marks the folder failing until a mirror works", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.failWrites = true;
    expect(await mirror(library, store)).toEqual({ ran: true, ok: false });
    expect(await folderStatus(store)).toEqual({
      kind: "failing",
      name: "Backups",
    });
    folder.failWrites = false;
    await mirror(library, store);
    expect((await folderStatus(store)).kind).toBe("connected");
  });

  it("a folder whose marker now names another library is failing", async () => {
    const { library } = await setup();
    const { folder, store } = await connected();
    folder.files.set(
      FOLDER_MARKER_NAME,
      new TextEncoder().encode('{"library_id":"someone-else"}'),
    );
    expect(await mirror(library, store)).toEqual({ ran: true, ok: false });
  });
});

describe("the record in meta", () => {
  it("stores and clears a record, filling fields older records lack", async () => {
    const { library } = await setup();
    const store = metaFolderStore(library);
    expect(await store.get()).toBeNull();
    // fake-indexeddb clones like a browser: a plain object stands in for
    // the handle, which a real browser clones as a handle.
    const handle = { name: "Backups" } as unknown as FolderHandle;
    await store.set({ handle, name: "Backups", lastOkAt: 5 } as FolderRecord);
    expect(await store.get()).toMatchObject({
      name: "Backups",
      lastOkAt: 5,
      paths: {},
      jsonHash: null,
      unreadable: [],
      failed: false,
    });
    // Only well-formed pairs of our own files survive a read.
    await store.set({
      handle,
      name: "Backups",
      lastOkAt: 5,
      paths: {
        good: { tinydoc: "Documents/A-1.tinydoc", md: "Documents/A-1.md" },
        outside: { tinydoc: "../secret.tinydoc", md: "Documents/A-1.md" },
        foreign: { tinydoc: "library.json", md: "Trash/B.md" },
        broken: { tinydoc: 5 },
        empty: null,
      },
    } as unknown as FolderRecord);
    expect((await store.get())?.paths).toEqual({
      good: { tinydoc: "Documents/A-1.tinydoc", md: "Documents/A-1.md" },
    });
    await store.set(null);
    expect(await store.get()).toBeNull();
    expect(BACKUP_FOLDER_META_KEY).toBe("backup_folder");
  });
});
