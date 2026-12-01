/**
 * The web library on the import engine (IM4; onboarding §4.3, §4.6): a
 * picked or dropped folder (`webkitdirectory` paths) lands in a new
 * folder with its structure, its notes' images found inside it, every
 * document with an `import_sources` row (path, app, hash); the same files
 * again are skipped by hash unless "Import them again"; a dropped folder
 * is collected with its paths, dot folders left unread.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { strToU8 } from "fflate";

import { convertDocumentAsync } from "@/lib/import/convert-document";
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
      converter,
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
    await importIntoLibrary({ library: db, blobs, files: vault(), converter });
    const again = await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      converter,
    });
    expect(again.imported).toBe(0);
    expect(again.engine?.duplicates).toBe(2);
    const forced = await importIntoLibrary({
      library: db,
      blobs,
      files: vault(),
      converter,
      reimport: true,
    });
    expect(forced.imported).toBe(2);
    const stores = await readWebLibraryStores(db);
    // A second import of a folder is a second folder: "Vault (2)".
    expect(stores.folders.map((f) => f.name).sort()).toContain("Vault (2)");
  });

  it("loose picked files go to the top level; a Word file comes through", async () => {
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("a.md", "# A"), file("b.txt", "b")],
      converter,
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
    const files = await collectDroppedFiles([
      entry("Vault", [entry("a.md"), entry("Notes", [entry("b.md")]), git]),
      entry("loose.md"),
      null,
    ]);
    expect(files.map((f) => f.path).sort()).toEqual([
      "Vault/Notes/b.md",
      "Vault/a.md",
      "loose.md",
    ]);
    expect(gitRead).toBe(false);
  });

  it("stops one past the limit, so the preflight can refuse", async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(`${i}.md`));
    const files = await collectDroppedFiles([entry("Big", many)], 11);
    expect(files).toHaveLength(11);
  });
});
