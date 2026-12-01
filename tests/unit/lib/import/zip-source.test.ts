/**
 * Zips as import sources (IM2; onboarding §4.7, §5.4 "Unit: zip limits"):
 * a zipped folder imports its contents, an Obsidian vault is detected,
 * and bombs, traversal names and damaged archives are refused before any
 * document is committed.
 */
import { describe, expect, test } from "bun:test";

import { strToU8, zipSync } from "fflate";

import { ZipError } from "@/lib/archive/zip";
import { convertDocument } from "@/lib/import/convert-document";
import {
  type CommitDocument,
  type ImportTarget,
  preflightImport,
  runImport,
} from "@/lib/import/engine";
import { IMPORT_LIMITS } from "@/lib/import/manifest";
import {
  ZIP_FILE_TOO_LARGE,
  zipImportSource,
  zipRefusal,
} from "@/lib/import/zip-source";

const desktop = IMPORT_LIMITS.desktop;

function target() {
  const commits: CommitDocument[] = [];
  const folders: { id: string; name: string; parentId: string | null }[] = [];
  const t: ImportTarget = {
    findImported: async () => [],
    folderNames: () => [],
    createFolder: async (name, parentId) => {
      const id = `f${folders.length + 1}`;
      folders.push({ id, name, parentId });
      return id;
    },
    commit: async (doc) => {
      commits.push(doc);
      return { outcome: "imported", id: `d${commits.length}` };
    },
  };
  return { t, commits, folders };
}

async function importZip(name: string, zip: Uint8Array) {
  const source = await zipImportSource(name, zip, desktop);
  const { t, commits, folders } = target();
  const preflight = await preflightImport(source, t, {
    limits: desktop,
    docx: true,
  });
  const report = await runImport({
    source,
    target: t,
    converter: { convertDocument: async (n, b) => convertDocument(n, b) },
    preflight,
    folderId: null,
    reimport: false,
    prepareImage: async () => "data:image/png;base64,AAAA",
  });
  return { source, preflight, report, commits, folders };
}

describe("zip sources", () => {
  test("a zipped vault: one folder, its structure, attachments by name, Obsidian", async () => {
    const zip = zipSync({
      "Vault/Home.md": strToU8("# Home\n\n![[pic.png]] and [[Ideas]]"),
      "Vault/Notes/Ideas.md": strToU8("# Ideas"),
      "Vault/attachments/pic.png": new Uint8Array([1, 2, 3]),
      "Vault/.obsidian/app.json": strToU8("{}"),
      "Vault/inner.zip": new Uint8Array(30),
    });
    const { source, preflight, report, commits, folders } = await importZip(
      "Vault.zip",
      zip,
    );
    expect(source.label).toBe("Vault");
    expect(source.sourceApp).toBe("obsidian");
    expect(preflight.imagesUsed).toBe(1);
    expect(folders.map((f) => [f.name, f.parentId])).toEqual([
      ["Vault", null],
      ["Notes", "f1"],
    ]);
    expect(commits.map((c) => [c.sourcePath, c.sourceApp])).toEqual([
      ["Home.md", "obsidian"],
      ["Notes/Ideas.md", "obsidian"],
    ]);
    expect(report.noteLinks).toBe(1);
    expect(report.imagesMissing).toBe(0);
    // A zip inside the zip: one level only.
    expect(report.skipped).toMatchObject([
      { path: "inner.zip", reason: "unsupported" },
    ]);
  });

  test("an export pair imports once, from the .tinydoc", async () => {
    const { preflight } = await importZip(
      "Backup.zip",
      zipSync({
        "Documents/Plan.md": strToU8("# Plan"),
        "Documents/Plan.tinydoc": new Uint8Array(10),
        "Documents/Other.md": strToU8("# Other"),
      }),
    );
    expect(preflight.documents.map((d) => d.entry.path)).toEqual([
      "Plan.tinydoc",
      "Other.md",
    ]);
  });

  test("files at the top keep their place (no shared folder to drop)", async () => {
    const source = await zipImportSource(
      "Notes.zip",
      zipSync({ "a.md": strToU8("a"), "b/c.md": strToU8("c") }),
      desktop,
    );
    expect(source.entries.map((e) => e.path)).toEqual(["a.md", "b/c.md"]);
  });
});

describe("refused before anything is committed", () => {
  const refusal = async (zip: Uint8Array) => {
    try {
      await zipImportSource("x.zip", zip, desktop);
      return null;
    } catch (error) {
      expect(error).toBeInstanceOf(ZipError);
      return zipRefusal(error, desktop);
    }
  };

  test("a bomb: one entry inflating far past 200×", async () => {
    const source = await zipImportSource(
      "bomb.zip",
      zipSync({ "a.md": new Uint8Array(8 * 1024 * 1024) }),
      desktop,
    ).catch((error: unknown) => error);
    // The ratio is checked on the directory, before inflating.
    expect(source).toBeInstanceOf(ZipError);
    expect(zipRefusal(source, desktop)).toEqual({
      reason: "too_large",
      max: desktop.maxTotalBytes,
    });
  });

  test("traversal and absolute names, and a damaged archive", async () => {
    for (const name of ["../evil.md", "/etc/passwd", "a/../../b.md"])
      expect(await refusal(zipSync({ [name]: strToU8("x") }))).toEqual({
        reason: "damaged",
      });
    const good = zipSync({ "a.md": strToU8("# A") });
    expect(await refusal(good.subarray(0, good.length - 10))).toEqual({
      reason: "damaged",
    });
  });

  test("the zip file itself over the cap says the cap", () => {
    expect(
      zipRefusal(new ZipError("too_large", ZIP_FILE_TOO_LARGE), desktop),
    ).toEqual({ reason: "too_large", max: 200 * 1024 * 1024 });
  });

  test("too many entries", async () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 12; i += 1) files[`${i}.md`] = strToU8("x");
    const limits = { ...desktop, maxEntries: 10 };
    const error = await zipImportSource("x.zip", zipSync(files), limits).catch(
      (e: unknown) => e,
    );
    expect(zipRefusal(error, limits)).toEqual({
      reason: "too_many_files",
      count: 10,
      max: 10,
      atLeast: true,
    });
  });
});
