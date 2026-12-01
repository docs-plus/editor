/**
 * The import engine (IM1; onboarding §4.3–§4.5, §5.2): preflight limits
 * and refusals, duplicate skip, one folder per import with " (2)" names,
 * nested folders merged past the library's depth, images resolved inside
 * the import set only, cancel and stopping errors.
 */
import { describe, expect, test } from "bun:test";

import { convertDocument } from "@/lib/import/convert-document";
import {
  type CommitDocument,
  type DocumentConverter,
  ImageIndex,
  type ImportSource,
  type ImportTarget,
  preflightImport,
  runImport,
  showsPreflight,
} from "@/lib/import/engine";
import type { ManifestEntry } from "@/lib/import/manifest";
import { IMPORT_LIMITS } from "@/lib/import/manifest";
import { cancelledLines } from "@/lib/import/report";

const enc = (text: string) => new TextEncoder().encode(text);

function source(
  files: Record<string, string | Uint8Array>,
  label: string | null = "Vault",
): ImportSource & { reads: number[] } {
  const paths = Object.keys(files);
  const reads: number[] = [];
  return {
    label,
    reads,
    entries: paths.map((path, index) => ({
      index,
      path,
      size:
        typeof files[path] === "string"
          ? enc(files[path]).length
          : files[path].length,
      // A file system time: fractional milliseconds.
      modifiedAt: 1_700_000_000_000.25,
    })),
    read: async (index) => {
      reads.push(index);
      const value = files[paths[index]];
      return typeof value === "string" ? enc(value) : value;
    },
  };
}

type Folder = { id: string; name: string; parentId: string | null };

function target(
  over: {
    maxDepth?: number;
    imported?: string[];
    folders?: Folder[];
    commit?: (doc: CommitDocument) => Promise<void>;
  } = {},
) {
  const folders: Folder[] = [...(over.folders ?? [])];
  const commits: CommitDocument[] = [];
  const depth = (id: string | null): number =>
    id === null
      ? 0
      : 1 + depth(folders.find((f) => f.id === id)?.parentId ?? null);
  const t: ImportTarget = {
    findImported: async (hashes) =>
      hashes
        .filter((hash) => over.imported?.includes(hash))
        .map((hash) => ({ hash, docId: "old", title: "Old", importedAt: 1 })),
    folderNames: (parentId) =>
      folders.filter((f) => f.parentId === parentId).map((f) => f.name),
    createFolder: async (name, parentId) => {
      if (depth(parentId) >= (over.maxDepth ?? 4)) return null;
      const id = `f${folders.length + 1}`;
      folders.push({ id, name, parentId });
      return id;
    },
    commit: async (doc) => {
      await over.commit?.(doc);
      commits.push(doc);
      return { outcome: "imported", id: `d${commits.length}` };
    },
  };
  return { target: t, folders, commits };
}

const inThread: DocumentConverter = {
  convertDocument: async (name, bytes) => convertDocument(name, bytes),
};

const desktop = { limits: IMPORT_LIMITS.desktop, docx: false };

async function importAll(
  src: ImportSource,
  tgt: ImportTarget,
  extra: Partial<Parameters<typeof runImport>[0]> = {},
) {
  const preflight = await preflightImport(src, tgt, desktop);
  return runImport({
    source: src,
    target: tgt,
    converter: inThread,
    preflight,
    folderId: null,
    reimport: false,
    prepareImage: async (_bytes, path) => `data:image/png;base64,${btoa(path)}`,
    ...extra,
  });
}

describe("preflight", () => {
  test("counts documents, used images and skipped files; dot files are silent", async () => {
    const src = source({
      "a.md": "# A\n\n![](img/x.png)",
      "b.txt": "b",
      "img/x.png": new Uint8Array(4),
      "img/unused.png": new Uint8Array(4),
      "doc.pdf": "%PDF",
      ".obsidian/app.json": "{}",
      ".DS_Store": "x",
    });
    const preflight = await preflightImport(src, target().target, desktop);
    expect(preflight.refused).toBeNull();
    expect(preflight.documents.map((d) => d.entry.path)).toEqual([
      "a.md",
      "b.txt",
    ]);
    expect(preflight.imagesUsed).toBe(1);
    expect(preflight.skipped.map((s) => [s.path, s.reason])).toEqual([
      ["doc.pdf", "unsupported"],
    ]);
    expect(preflight.total).toBe(4);
    expect(showsPreflight(preflight)).toBe(true);
    // Images are never read in the preflight.
    expect(src.reads.sort()).toEqual([0, 1]);
  });

  test("too many entries, too many bytes, or nothing importable refuse it all", async () => {
    const many = source(
      Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [`${i}.md`, "x"]),
      ),
    );
    const limits = { maxEntries: 10, maxTotalBytes: 5, maxArchiveBytes: 5 };
    expect(
      (await preflightImport(many, target().target, { limits, docx: false }))
        .refused,
    ).toEqual({ reason: "too_many_files", count: 11, max: 10 });
    expect(
      (
        await preflightImport(source({ "a.md": "123456" }), target().target, {
          limits,
          docx: false,
        })
      ).refused,
    ).toEqual({ reason: "too_large", max: 5 });
    expect(
      (
        await preflightImport(
          source({ "a.pdf": "x" }),
          target().target,
          desktop,
        )
      ).refused,
    ).toEqual({ reason: "nothing" });
  });

  test("a folder walk that stopped at a bound is refused as more than the cap", async () => {
    const src = {
      ...source({ "a.md": "# A" }),
      total: 10_000,
      totalAtLeast: true,
    };
    expect(
      (await preflightImport(src, target().target, desktop)).refused,
    ).toEqual({
      reason: "too_many_files",
      count: 10_000,
      max: 10_000,
      atLeast: true,
    });
  });

  test("loose files, ten or fewer, skip the preflight sheet", async () => {
    const preflight = await preflightImport(
      source({ "a.md": "a", "b.md": "b" }, null),
      target().target,
      desktop,
    );
    expect(showsPreflight(preflight)).toBe(false);
  });
});

describe("folders", () => {
  test("one new folder per import, with a (2) name when taken; structure kept", async () => {
    const {
      target: t,
      folders,
      commits,
    } = target({
      folders: [{ id: "x", name: "Vault", parentId: null }],
    });
    const report = await importAll(
      source({
        "top.md": "# Top",
        "Notes/Sub/deep.md": "# Deep",
        "Notes/n.md": "# N",
      }),
      t,
    );
    expect(folders.map((f) => [f.name, f.parentId])).toEqual([
      ["Vault", null],
      ["Vault (2)", null],
      ["Notes", "f2"],
      ["Sub", "f3"],
    ]);
    expect(report.folderId).toBe("f2");
    expect(commits.map((c) => [c.sourcePath, c.folderId])).toEqual([
      ["top.md", "f2"],
      ["Notes/Sub/deep.md", "f4"],
      ["Notes/n.md", "f3"],
    ]);
    expect(report.imported).toHaveLength(3);
    // The commit guard takes whole milliseconds only.
    expect(commits.every((c) => c.modifiedAt === 1_700_000_000_000)).toBe(true);
  });

  test("folders deeper than the library allows merge into their parent, counted", async () => {
    const { target: t, commits } = target({ maxDepth: 2 });
    const report = await importAll(
      source({ "a/b/c/d.md": "# D", "a/e.md": "# E" }),
      t,
    );
    expect(commits.map((c) => c.folderId)).toEqual(["f2", "f2"]);
    expect(report.mergedDocuments).toBe(1);
  });

  test("an empty import makes no folder", async () => {
    const { target: t, folders } = target({ imported: [] });
    await importAll(source({ "a.md": "# A" }), t, {
      signal: AbortSignal.abort(),
    });
    expect(folders).toHaveLength(0);
  });
});

describe("images", () => {
  test("relative to the note, then by name (shortest path), never outside the set", async () => {
    const { target: t, commits } = target();
    const report = await importAll(
      source({
        "Notes/a.md":
          "# A\n\n![](pics/one.png)\n\n![[two.png]]\n\n![](../../etc/x.png)\n\n![](gone.png)",
        "Notes/pics/one.png": new Uint8Array(4),
        "deep/er/two.png": new Uint8Array(4),
        "two.png": new Uint8Array(4),
      }),
      t,
    );
    expect(commits).toHaveLength(1);
    expect(report.imagesMissing).toBe(2);
  });

  test("a document's images past its budget are left out; the note imports", async () => {
    const { target: t, commits } = target();
    const big = `data:image/png;base64,${"A".repeat(20 * 1024 * 1024)}`;
    const report = await importAll(
      source({
        "a.md": "# A\n\n![](one.png)\n\n![](two.png)",
        "one.png": new Uint8Array(4),
        "two.png": new Uint8Array(4),
      }),
      t,
      { prepareImage: async () => big },
    );
    expect(commits).toHaveLength(1);
    expect(report.imagesOverBudget).toBe(1);
    expect(new TextDecoder().decode(commits[0].state)).toContain(
      "Image left out",
    );
  });

  test("an image several notes use is prepared once, then let go", async () => {
    const { target: t } = target();
    let prepared = 0;
    await importAll(
      source({
        "a.md": "# A\n\n![](pic.png)",
        "b.md": "# B",
        "c.md": "# C\n\n![](pic.png)",
        "pic.png": new Uint8Array(4),
      }),
      t,
      {
        prepareImage: async () => {
          prepared += 1;
          return "data:image/png;base64,AAAA";
        },
      },
    );
    expect(prepared).toBe(1);
  });

  test("ImageIndex resolution order", () => {
    const entries: ManifestEntry[] = [
      "Notes/pics/one.png",
      "deep/er/two.png",
      "two.png",
      "att/three.png",
    ].map((path, index) => ({ index, path, size: 1, modifiedAt: null }));
    const index = new ImageIndex(entries);
    expect(index.find("pics/one.png", "Notes/a.md")?.path).toBe(
      "Notes/pics/one.png",
    );
    expect(index.find("tinydocy-embed:two.png", "Notes/a.md")?.path).toBe(
      "two.png",
    );
    expect(index.find("tinydocy-embed:er%2Ftwo.png", "x.md")?.path).toBe(
      "deep/er/two.png",
    );
    expect(index.find("Three.PNG", "x.md")?.path).toBe("att/three.png");
    expect(index.find("../../../two.png", "Notes/a.md")).toBeNull();
    expect(index.find("nope/two.png", "x.md")).toBeNull();
  });
});

describe("duplicates, cancel and stops", () => {
  test("files imported before are skipped unless Import them again", async () => {
    const src = source({ "a.md": "# A", "b.md": "# B" }, null);
    const first = target();
    await importAll(src, first.target);
    const hashes = first.commits.map((c) => c.sourceHash);
    const again = target({ imported: [hashes[0]] });
    const skipped = await importAll(src, again.target);
    expect(skipped.duplicates).toBe(1);
    expect(again.commits.map((c) => c.sourcePath)).toEqual(["b.md"]);
    const forced = target({ imported: hashes });
    await importAll(src, forced.target, { reimport: true });
    expect(forced.commits).toHaveLength(2);
  });

  test("cancel stops between documents and keeps what was committed", async () => {
    const controller = new AbortController();
    const { target: t } = target({
      commit: async () => controller.abort(),
    });
    const report = await importAll(
      source({ "a.md": "# A", "b.md": "# B", "c.md": "# C" }),
      t,
      { signal: controller.signal },
    );
    expect(report.cancelled).toBe(true);
    expect(report.imported).toHaveLength(1);
  });

  test("3 files that take too long stop the import, with trivial files between them", async () => {
    // Files named slow-* time out in the worker.
    const converter: DocumentConverter = {
      convertDocument: async (name, bytes) =>
        name.startsWith("slow")
          ? { ok: false, failure: "too_slow" }
          : convertDocument(name, bytes),
    };
    const files = (names: string[]) =>
      source(Object.fromEntries(names.map((n) => [n, `# ${n}`])));
    const run = (names: string[]) =>
      importAll(files(names), target().target, { converter });

    // Alternating with trivial files doesn't get around it.
    const stopped = await run([
      "slow-1.md",
      "a.md",
      "slow-2.md",
      "b.md",
      "slow-3.md",
      "c.md",
      "d.md",
    ]);
    expect(stopped).toMatchObject({ cancelled: true, stoppedSlow: true });
    expect(stopped.imported.map((d) => d.path)).toEqual(["a.md", "b.md"]);
    expect(stopped.skipped.map((f) => [f.path, f.reason])).toEqual([
      ["slow-1.md", "too_slow"],
      ["slow-2.md", "too_slow"],
      ["slow-3.md", "too_slow"],
    ]);
    expect(cancelledLines(stopped).title).toBe(
      "Import stopped: 3 files took too long to convert.",
    );

    const kept = await run(["slow-1.md", "a.md", "slow-2.md", "b.md"]);
    expect(kept).toMatchObject({ cancelled: false, stoppedSlow: false });
    expect(kept.imported.map((d) => d.path)).toEqual(["a.md", "b.md"]);
  });

  test("a full disk stops the import, with the report so far", async () => {
    let n = 0;
    const { target: t } = target({
      commit: async () => {
        n += 1;
        if (n === 2)
          throw Object.assign(new Error("full"), { code: "disk_full" });
      },
    });
    const error = await importAll(
      source({ "a.md": "# A", "b.md": "# B", "c.md": "# C" }),
      t,
    ).catch((e: unknown) => e);
    expect((error as { code: string }).code).toBe("disk_full");
    expect(
      (error as { report: { imported: unknown[] } }).report.imported,
    ).toHaveLength(1);
  });

  test("one bad file is reported; the rest import", async () => {
    const { target: t } = target();
    const report = await importAll(
      source({ "a.md": "# A", "bad.md": new Uint8Array([0xff, 0xfe]) }),
      t,
    );
    expect(report.imported).toHaveLength(1);
    expect(report.skipped).toMatchObject([
      { path: "bad.md", reason: "corrupt" },
    ]);
  });
});
