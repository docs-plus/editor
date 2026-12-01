/**
 * LJ1 exit criterion (offline data-model revision §7.1): the identity round
 * trip desktop → web → desktop is byte-equal on user-intent fields. Each
 * hop goes through a real store: a format 2 library on `bun:sqlite` and
 * the web library on `fake-indexeddb`, read back by the same functions
 * Export all uses (`readLibraryTables`, `readWebLibraryStores`).
 */
import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import type { Library } from "@/desktop/storage/engine/library";
import {
  desktopTablesFromLibraryJson,
  libraryJsonFromDesktop,
  readLibraryTables,
} from "@/desktop/storage/engine/library-json";
import { readLibraryJson } from "@/lib/library-format/read";
import { defaultDocFile } from "@/lib/library-format/rows";
import type { LibraryJson } from "@/lib/library-format/schema";
import { writeLibraryJson } from "@/lib/library-format/write";
import {
  libraryJsonFromWeb,
  readWebLibraryStores,
  webStoresFromLibraryJson,
} from "@/lib/platform/web/library/library-json";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  insertDesktopTables,
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";
import {
  createClock,
  createTempDir,
  createTestHost,
  mustTag,
  openTestLibrary,
} from "@/tests/helpers/storage-library";
import { rawDb } from "@/tests/helpers/storage-repair";

const EXPORTED_AT = Date.UTC(2026, 10, 30, 12, 0, 0);
const cleanUps: (() => void)[] = [];

afterEach(() => {
  for (const cleanUp of cleanUps.splice(0)) cleanUp();
});

function freshDesktop(): Library {
  const temp = createTempDir();
  const clock = createClock();
  const library = openTestLibrary(temp.dir, createTestHost(clock));
  cleanUps.push(() => {
    library.shutdown();
    temp.cleanUp();
  });
  return library;
}

function filesOf(library: LibraryJson) {
  const files = new Map(library.docs.map((doc) => [doc.id, doc.file]));
  return (doc: { id: string }) => files.get(doc.id) ?? defaultDocFile(doc);
}

function exportDesktop(library: Library, fileOf = defaultDocFile): string {
  return writeLibraryJson(
    libraryJsonFromDesktop(readLibraryTables(rawDb(library)), {
      exportedAt: EXPORTED_AT,
      fileOf,
    }),
  );
}

/** Restores `text` into a fresh desktop library and exports it again. */
function viaDesktop(text: string): string {
  const { library } = readLibraryJson(text);
  const desktop = freshDesktop();
  const db = rawDb(desktop);
  insertDesktopTables(db, desktopTablesFromLibraryJson(library));
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  return exportDesktop(desktop, filesOf(library));
}

/** Restores `text` into a fresh web library and exports it again. */
async function viaWeb(text: string): Promise<string> {
  const { library } = readLibraryJson(text);
  const web = await createFakeBrowser().open();
  try {
    await putWebStores(web, webStoresFromLibraryJson(library));
    return writeLibraryJson(
      libraryJsonFromWeb(await readWebLibraryStores(web), {
        exportedAt: EXPORTED_AT,
        fileOf: filesOf(library),
      }),
    );
  } finally {
    web.close();
  }
}

describe("library.json identity round trip (LJ1)", () => {
  it("desktop → web → desktop is byte-equal for a library using every field", async () => {
    const fixture = { ...richLibraryJson(), exported_at: EXPORTED_AT };
    const desktop = viaDesktop(writeLibraryJson(fixture));
    expect(desktop).toBe(writeLibraryJson(fixture));
    const web = await viaWeb(desktop);
    expect(web).toBe(desktop);
    expect(viaDesktop(web)).toBe(desktop);
  });

  it("web → desktop → web is byte-equal too", async () => {
    const fixture = { ...richLibraryJson(), exported_at: EXPORTED_AT };
    const web = await viaWeb(writeLibraryJson(fixture));
    const desktop = viaDesktop(web);
    expect(desktop).toBe(web);
    expect(await viaWeb(desktop)).toBe(web);
  });

  it("a library built through the desktop engine survives the trip", async () => {
    const library = freshDesktop();
    const work = library.createFolder({ name: "Work" });
    const inner = library.createFolder({
      name: "Inner",
      parentId: work?.id ?? null,
    });
    const old = library.createFolder({ name: "Old" });
    if (!work || !inner || !old) throw new Error("no folder");
    library.setFolderView(work.id, {
      sort: "modified desc",
      view: "preview",
      group: "date",
    });
    const pinned = library.createDoc({ title: "Plan", folderId: inner.id });
    const template = library.createDoc({ title: "Weekly", kind: "template" });
    const trashedInFolder = library.createDoc({
      title: "Gone",
      folderId: old.id,
    });
    const trashed = library.createDoc({ title: "Draft" });
    library.pinDoc(pinned.id, "a0");
    const cafe = mustTag(library, "Café", "#ff8800");
    const book = mustTag(library, "کتاب");
    library.setDocTags(pinned.id, [cafe.id, book.id]);
    library.setDocTags(template.id, [book.id]);
    const state = (() => {
      const doc = new Y.Doc();
      doc.getText("t").insert(0, "hello");
      return Y.encodeStateAsUpdate(doc);
    })();
    library.importDoc(
      {
        title: "Imported",
        folderId: null,
        schema: 0,
        lineage: null,
        tags: ["Café"],
        createdAt: null,
        modifiedAt: null,
        sourceName: "notes.md",
      },
      state,
    );
    library.trashDoc(trashed.id);
    library.trashFolder(old.id);
    rawDb(library)
      .prepare(
        "INSERT INTO doc_view (doc_id, width, place, remote_images) VALUES (?, 'wide', 'toc-1', 1)",
      )
      .run(pinned.id);

    const text = exportDesktop(library);
    const { library: json } = readLibraryJson(text);
    expect(json.docs).toHaveLength(5);
    expect(json.docs.find((d) => d.id === pinned.id)).toMatchObject({
      pinned: true,
      pin_key: "a0",
      tags: ["Café", "کتاب"],
      view: { width: "wide", place: "toc-1", remote_images: true },
    });
    expect(
      json.docs.find((d) => d.id === trashedInFolder.id)?.trash_group,
    ).toBe(json.folders.find((f) => f.id === old.id)?.trash_group ?? "none");
    expect(json.docs.filter((d) => d.import_source)).toHaveLength(1);
    expect(json.tags.map((t) => [t.name, t.color])).toEqual([
      ["Café", "#ff8800"],
      ["کتاب", null],
    ]);

    const web = await viaWeb(text);
    expect(web).toBe(text);
    expect(viaDesktop(web)).toBe(text);
  });

  it("a restore never takes derived columns: everything is stale until derived", () => {
    const tables = desktopTablesFromLibraryJson(richLibraryJson(), {
      mintTagId: (() => {
        let n = 0;
        return () => `tag-${++n}`;
      })(),
    });
    for (const doc of tables.docs) {
      expect(doc).toMatchObject({
        head_seq: 0,
        derived_seq: null,
        links_hash: null,
        headings_hash: null,
        snippet: "",
        size_bytes: 0,
        mirrored_at: null,
      });
      expect(doc.title_key.length).toBeGreaterThan(0);
    }
    expect(tables.tags.map((t) => t.id)).toEqual(["tag-1", "tag-2", "tag-3"]);
    expect(tables.tags.find((t) => t.name === "Café")?.name_key).toBe("cafe");
    const web = webStoresFromLibraryJson(richLibraryJson());
    for (const doc of web.docs) {
      expect(doc).toMatchObject({ stale: 1, exported_at: null, md_at: null });
      expect(doc.list_key).toEqual([doc.folder_id ?? "", doc.trashed_at ?? ""]);
    }
    expect(web.folders.find((f) => f.id === "f1")?.parent_key).toBe("");
  });

  it("turns remote images off for a file from another library", () => {
    const fixture = richLibraryJson();
    const view = (tables: ReturnType<typeof desktopTablesFromLibraryJson>) =>
      tables.docViews.find((row) => row.doc_id === "doc-1")?.remote_images;
    expect(view(desktopTablesFromLibraryJson(fixture))).toBe(1);
    expect(
      view(
        desktopTablesFromLibraryJson(fixture, {
          localLibraryId: fixture.library_id,
        }),
      ),
    ).toBe(1);
    expect(
      view(
        desktopTablesFromLibraryJson(fixture, {
          localLibraryId: "another-library",
        }),
      ),
    ).toBe(0);
    const web = webStoresFromLibraryJson(fixture, {
      localLibraryId: "another-library",
    });
    expect(web.docViews.every((row) => row.remote_images === false)).toBe(true);
  });
});
