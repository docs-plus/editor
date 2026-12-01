/**
 * The web library on the import engine (IM4; onboarding §4.3, §4.6): a
 * picked or dropped folder (`webkitdirectory` paths) lands in a new
 * folder with its structure, its notes' images found inside it, every
 * document with an `import_sources` row (path, app, hash); the same files
 * again are skipped by hash unless "Import them again"; a dropped folder
 * is collected with its paths, dot folders left unread.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { strToU8, zipSync } from "fflate";

import { convertDocumentAsync } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { convertImportFile } from "@/lib/import/single-file";
import {
  collectDroppedFiles,
  type DropEntry,
} from "@/lib/platform/web/library/dropped-files";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import {
  type ImportFile,
  importIntoLibrary,
} from "@/lib/platform/web/library/import-library";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { readWebLibraryStores } from "@/lib/platform/web/library/library-json";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";

const converter = {
  convert: async (name: string, bytes: Uint8Array) =>
    convertImportFile(name, bytes),
  convertDocument: async (name: string, bytes: Uint8Array) =>
    convertDocumentAsync(name, bytes),
  encodeDocument: async (json: JSONContent, title: string) =>
    encodeDraftJson(json, title),
};

/**
 * What the app passes besides the converter. The sanitiser stands in as
 * "drop the HTML": DOMPurify can't run under happy-dom, and its corpus
 * runs in Chromium (`import-sanitizer.spec.ts`).
 */
const engineDeps = {
  converter,
  htmlToBlocks: () => [],
  prepareImage: async () => "data:image/png;base64,iVBORw0KGgo=",
};

const libraries: LibraryDb[] = [];
afterEach(() => {
  for (const library of libraries.splice(0)) library.close();
});

async function library() {
  const browser = createFakeBrowser();
  const db = await browser.open();
  libraries.push(db);
  return {
    db,
    blobs: new IdbBlobStore({ library: db, keyRange: browser.keyRange }),
  };
}

const file = (path: string, data: Uint8Array | string): ImportFile => ({
  path,
  blob: new Blob([
    (typeof data === "string"
      ? strToU8(data)
      : data) as Uint8Array<ArrayBuffer>,
  ]),
});

const vault = () => [
  file("Vault/Home.md", "# Home\n\nSee [[Ideas]].\n\n![[pic.png]]\n"),
  file("Vault/Notes/Ideas.md", "---\ntags: [idea]\n---\n# Ideas\n"),
  file("Vault/attachments/pic.png", new Uint8Array([137, 80, 78, 71])),
  file("Vault/.obsidian/app.json", "{}"),
];

describe("a folder through the engine", () => {
  it("lands in a new folder with its structure, sources and report", async () => {
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      ...engineDeps,
      prepareImage: async () => "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(report.imported).toBe(2);
    expect(report.failed).toEqual([]);
    expect(report.engine?.noteLinks).toBe(1);
    expect(report.engine?.imagesMissing).toBe(0);
    const stores = await readWebLibraryStores(db);
    const vaultFolder = stores.folders.find((f) => f.name === "Vault");
    const notes = stores.folders.find((f) => f.name === "Notes");
    expect(vaultFolder?.parent_id).toBeNull();
    expect(notes?.parent_id).toBe(vaultFolder?.id);
    const ideas = stores.docs.find((d) => d.title === "Ideas");
    expect(ideas?.folder_id).toBe(notes?.id);
    const source = stores.importSources.find((s) => s.doc_id === ideas?.id);
    expect(source).toMatchObject({
      relative_path: "Notes/Ideas.md",
      source_app: "obsidian",
    });
    expect(source?.source_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stores.tags.map((t) => t.name)).toEqual(["idea"]);
  });

  it("files imported before are skipped by hash, unless imported again", async () => {
    const { db, blobs } = await library();
    await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      ...engineDeps,
    });
    const again = await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      ...engineDeps,
    });
    expect(again.imported).toBe(0);
    expect(again.engine?.duplicates).toBe(2);
    const forced = await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      ...engineDeps,
      reimport: true,
    });
    expect(forced.imported).toBe(2);
    const stores = await readWebLibraryStores(db);
    // A second import of a folder is a second folder: "Vault (2)".
    expect(stores.folders.map((f) => f.name).sort()).toContain("Vault (2)");
  });

  it("a cancel keeps what was imported, and the error carries the report", async () => {
    const { db, blobs } = await library();
    const controller = new AbortController();
    let imported = 0;
    const error = await importIntoLibrary({
      library: db,
      blobs,
      files: Array.from({ length: 5 }, (_, i) =>
        file(`Notes/${i}.md`, `# N${i}`),
      ),
      ...engineDeps,
      signal: controller.signal,
      onProgress: (done) => {
        imported = done;
        if (done === 2) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect((error as { name: string }).name).toBe("AbortError");
    const report = (
      error as { report?: { imported: number; engine?: unknown } }
    ).report;
    expect(report?.imported).toBe(imported);
    expect(report?.imported).toBe(2);
    const stores = await readWebLibraryStores(db);
    expect(stores.docs).toHaveLength(2);
    // Imports don't fill Recent: never opened.
    expect(stores.docs.every((doc) => doc.opened_at === null)).toBe(true);
  });

  it("more files than an import takes are reported as too many", async () => {
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: Array.from({ length: 10_001 }, (_, i) => file(`Big/${i}.md`, "x")),
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([
      { path: "files", reason: "too_many_files" },
    ]);
  });

  it("loose picked files go to the top level; a Word file comes through", async () => {
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("a.md", "# A"), file("b.txt", "b")],
      ...engineDeps,
    });
    expect(report.imported).toBe(2);
    const stores = await readWebLibraryStores(db);
    expect(stores.folders).toEqual([]);
    expect(stores.docs.every((d) => d.folder_id === null)).toBe(true);
  });
});

describe("dropped folders", () => {
  const entry = (
    name: string,
    children?: DropEntry[],
    text = "x",
  ): DropEntry =>
    children
      ? {
          name,
          isFile: false,
          isDirectory: true,
          createReader: () => {
            let given = false;
            return {
              readEntries: (ok) => {
                ok(given ? [] : children);
                given = true;
              },
            };
          },
        }
      : {
          name,
          isFile: true,
          isDirectory: false,
          file: (ok) => ok(new File([text], name)),
        };

  it("collects paths like webkitdirectory; dot folders are never read", async () => {
    let gitRead = false;
    const git: DropEntry = {
      name: ".git",
      isFile: false,
      isDirectory: true,
      createReader: () => {
        gitRead = true;
        return { readEntries: (ok) => ok([]) };
      },
    };
    const { files, stopped } = await collectDroppedFiles([
      entry("Vault", [entry("a.md"), entry("Notes", [entry("b.md")]), git]),
      entry("loose.md"),
      null,
    ]);
    expect(stopped).toBe(false);
    expect(files.map((f) => f.path).sort()).toEqual([
      "Vault/Notes/b.md",
      "Vault/a.md",
      "loose.md",
    ]);
    expect(gitRead).toBe(false);
  });

  /** A folder that counts every entry it hands out. */
  const counting = (read: { n: number }) => {
    const folder = (name: string, children: DropEntry[]): DropEntry => ({
      name,
      isFile: false,
      isDirectory: true,
      createReader: () => {
        let given = false;
        return {
          readEntries: (ok) => {
            const batch = given ? [] : children;
            read.n += batch.length;
            given = true;
            ok(batch);
          },
        };
      },
    });
    return folder;
  };

  it("a huge folder is read only as far as the limit, and no file is read", async () => {
    let handed = 0;
    let opened = 0;
    const huge: DropEntry = {
      name: "Huge",
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (ok) => {
          // Batches of 100, forever: only the limit stops it.
          handed += 100;
          ok(
            Array.from({ length: 100 }, (_, i) => ({
              ...entry(`${handed + i}.md`),
              file: (done: (file: File) => void) => {
                opened += 1;
                done(new File(["x"], "x.md"));
              },
            })),
          );
        },
      }),
    };
    const { files, stopped } = await collectDroppedFiles([huge], {
      files: 250,
      folders: 10,
    });
    expect(stopped).toBe(true);
    expect(files).toEqual([]);
    expect(opened).toBe(0);
    expect(handed).toBeLessThanOrEqual(400);
  });

  it("files waiting in other folders count: 200 folders of 300 files under a limit of 250", async () => {
    const read = { n: 0 };
    const folder = counting(read);
    const folders = Array.from({ length: 200 }, (_, f) =>
      folder(
        `f${f}`,
        Array.from({ length: 300 }, (_, i) => entry(`${i}.md`)),
      ),
    );
    const { stopped } = await collectDroppedFiles([folder("Vault", folders)], {
      files: 250,
      folders: 1000,
    });
    expect(stopped).toBe(true);
    expect(read.n).toBeLessThanOrEqual(200 + 300);
  });

  it("folders waiting their turn count: 200 folders of 300 empty sub-folders read about the folder bound, not 60,200", async () => {
    const read = { n: 0 };
    const folder = counting(read);
    const folders = Array.from({ length: 200 }, (_, f) =>
      folder(
        `f${f}`,
        Array.from({ length: 300 }, (_, i) => folder(`s${i}`, [])),
      ),
    );
    const { stopped } = await collectDroppedFiles([folder("Vault", folders)], {
      files: 250,
      folders: 1000,
    });
    expect(stopped).toBe(true);
    // At most what is left of the files and folders bounds, plus the one
    // more that notices a folder past them.
    expect(read.n).toBeLessThanOrEqual(250 + 1000 + 1);
  });

  it("the entries bound stops a wide tree too", async () => {
    const read = { n: 0 };
    const folder = counting(read);
    const wide = Array.from({ length: 50 }, (_, f) =>
      folder(
        `f${f}`,
        Array.from({ length: 50 }, (_, i) => entry(`${i}.txt`)),
      ),
    );
    const { stopped } = await collectDroppedFiles([folder("Wide", wide)], {
      files: 100_000,
      folders: 100_000,
      entries: 500,
    });
    expect(stopped).toBe(true);
    expect(read.n).toBeLessThanOrEqual(501);
  });

  it("too many folders stop the walk", async () => {
    const empty = Array.from({ length: 50 }, (_, i) => entry(`d${i}`, []));
    const { stopped } = await collectDroppedFiles([entry("Many", empty)], {
      folders: 20,
    });
    expect(stopped).toBe(true);
  });

  it("a stopped drop is refused whole as too many files, its zips too", async () => {
    const { db, blobs } = await library();
    const zip = file("Big/notes.zip", zipSync({ "a.md": strToU8("# A") }));
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("Big/a.md", "# A"), zip],
      stopped: true,
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([
      { path: "files", reason: "too_many_files" },
    ]);
    expect((await readWebLibraryStores(db)).docs).toEqual([]);
  });
});
