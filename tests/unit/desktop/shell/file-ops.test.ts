/**
 * P2.8b file operations in main: paths never cross IPC, jobs belong to one
 * window, files are re-checked at read time and commit once, a `.tinydoc`
 * of a document you have asks first, exports answer with a token that
 * `shell.reveal` takes, and the guards refuse what a renderer must not send.
 */
import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import {
  type BackupChoice,
  type BackupInfo,
  backupMessage,
  createFileOps,
  type FileOpsDeps,
  type FileStat,
  IMPORT_EXTENSIONS,
  IMPORT_JOB_TTL_MS,
  importCapFor,
  safeExportName,
  shortDate,
} from "@/desktop/main/file-ops";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { calls } from "@/desktop/shared/ipc-contract";
import {
  MAX_IMPORT_MARKDOWN_BYTES,
  MAX_IMPORT_STATE_BYTES,
  MAX_IMPORT_TEXT_BYTES,
} from "@/desktop/shared/limits";
import { entryKindOf, MAX_BYTES_BY_KIND } from "@/lib/import/manifest";
import { IMPORT_EXTENSIONS as LIB_IMPORT_EXTENSIONS } from "@/lib/import/single-file";
import { decodeTinydoc } from "@/lib/tinydoc/format";

const A = 1;
/** The fake clock: 30 Nov 2026, local time. */
const NOW = new Date(2026, 10, 30, 12).getTime();
const B = 2;
const LINEAGE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const DOC_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

type FakeFile = {
  bytes: Uint8Array;
  link?: boolean;
  fifo?: boolean;
  /** Another file put at the same name (a new inode). */
  ino?: number;
  /** Bytes a reader finds past the size the open reported (still growing). */
  grows?: number;
  mtimeMs?: number;
};

function setup(
  over: {
    files?: Record<string, FakeFile>;
    picks?: string[] | null;
    savePath?: string | null;
    backupChoice?: BackupChoice | "throw";
    lineageOwner?: { id: string; title: string } | null;
    writeError?: string;
    /** Folder reads wait for this (a slow disk). */
    readdirGate?: Promise<void>;
    lstatGate?: Promise<void>;
  } = {},
) {
  const files: Record<string, FakeFile> = over.files ?? {
    "/docs/notes.md": { bytes: new TextEncoder().encode("# Notes") },
  };
  let now = NOW;
  const calls_: Array<{ op: string; args: unknown }> = [];
  const revealed: string[] = [];
  const written: Record<string, Uint8Array> = {};
  const asked: BackupInfo[] = [];
  const reads: Array<{ path: string; max: number }> = [];
  const call = (async (op: string, args: unknown) => {
    calls_.push({ op, args });
    if (op === "findLineage") return over.lineageOwner ?? null;
    if (op === "importDoc")
      return { id: DOC_ID, linkKey: "x", lineage: LINEAGE, rev: 1 };
    if (op === "listDailyCopies")
      return ["2026-11-20", "2026-11-22", "2026-11-21"];
    if (op === "readDailyCopy") return new Uint8Array([1, 2, 3]);
    if (op === "docIdentity") return { lineage: LINEAGE, schema: 0 };
    if (op === "findImportSources")
      return [
        { hash: "a".repeat(64), docId: DOC_ID, title: "Notes", importedAt: 1 },
      ];
    throw Object.assign(new Error("nope"), { code: "not_found" });
  }) as StorageCall;
  const isDir = (path: string) =>
    Object.keys(files).some((name) => name.startsWith(`${path}/`));
  const stat = (path: string): FileStat => {
    const file = files[path];
    if (!file && isDir(path))
      return {
        isFile: false,
        isSymbolicLink: false,
        size: 0,
        mtimeMs: 0,
        dev: 1,
        ino: 99,
      };
    if (!file) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return {
      isFile: !file.fifo,
      isSymbolicLink: Boolean(file.link),
      size: file.bytes.byteLength,
      mtimeMs: file.mtimeMs ?? 0,
      dev: 1,
      ino: file.ino ?? 1,
    };
  };
  const deps: FileOpsDeps = {
    call,
    fs: {
      lstat: async (path) => {
        await over.lstatGate;
        return stat(path);
      },
      open: async (path) => {
        const file = files[path];
        if (file?.link)
          throw Object.assign(new Error("ELOOP"), { code: "ELOOP" });
        return {
          stat: { ...stat(path), isSymbolicLink: false },
          read: async (max) => {
            reads.push({ path, max });
            const all = new Uint8Array(
              file.bytes.byteLength + (file.grows ?? 0),
            );
            all.set(file.bytes);
            return all.subarray(0, max);
          },
          close: async () => undefined,
        };
      },
      readdir: async (path, max) => {
        await over.readdirGate;
        if (!isDir(path))
          throw Object.assign(new Error("ENOTDIR"), { code: "ENOTDIR" });
        const names = new Set(
          Object.keys(files)
            .filter((name) => name.startsWith(`${path}/`))
            .map((name) => name.slice(path.length + 1).split("/")[0]),
        );
        return [...names].slice(0, max).map((name) => {
          const full = `${path}/${name}`;
          const file = files[full];
          return {
            name,
            isFile: Boolean(file) && !file.link && !file.fifo,
            isDirectory: !file && isDir(full),
            isSymbolicLink: Boolean(file?.link),
          };
        });
      },
      writeFileAtomic: async (path, data) => {
        if (over.writeError)
          throw Object.assign(new Error("w"), { code: over.writeError });
        written[path] = data;
      },
    },
    pickImportFiles: async () =>
      over.picks === undefined ? Object.keys(files) : over.picks,
    pickExportPath: async (_w, name) =>
      over.savePath === undefined ? `/out/${name}` : over.savePath,
    askAboutBackup: async (_w, info) => {
      asked.push(info);
      if (over.backupChoice === "throw") throw new Error("window gone");
      return over.backupChoice ?? "copy";
    },
    reveal: (path) => revealed.push(path),
    libraryDir: "/lib/library",
    baseName: (path) => path.slice(path.lastIndexOf("/") + 1),
    joinPath: (...parts) => parts.join("/"),
    now: () => now,
    log: () => undefined,
  };
  const ops = createFileOps(deps);
  const { handlers } = createDocHandlers({
    registry: new OpenDocRegistry(),
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test",
    files: ops,
  });
  return {
    ops,
    handlers,
    files,
    seen: calls_,
    revealed,
    written,
    asked,
    reads,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const commitArgs = (jobId: string, over: Record<string, unknown> = {}) => ({
  jobId,
  index: 0,
  title: "Notes",
  state: new Uint8Array([0, 0]),
  schema: 0,
  lineage: null,
  tags: [],
  createdAt: null,
  modifiedAt: null,
  savedAt: null,
  folderId: null,
  sourcePath: null,
  sourceHash: null,
  sourceApp: null,
  ...over,
});

async function pickJob(env: ReturnType<typeof setup>, windowId = A) {
  const picked = await env.handlers["dialog.import"](windowId, {});
  if (!picked.ok || !picked.value) throw new Error("no job");
  return picked.value as {
    jobId: string;
    label: string | null;
    sourceApp: string;
    files: { name: string; path: string; refused: string | null }[];
  };
}

describe("import jobs", () => {
  test("a pick gives base names and refusals, never a path", async () => {
    const env = setup({
      files: {
        "/docs/notes.md": { bytes: new Uint8Array(10) },
        "/docs/report.pages": { bytes: new Uint8Array(10) },
        "/docs/big.md": {
          bytes: new Uint8Array(MAX_IMPORT_MARKDOWN_BYTES + 1),
        },
        "/docs/link.md": { bytes: new Uint8Array(1), link: true },
      },
    });
    const job = await pickJob(env);
    expect(job.files.map((f) => [f.name, f.refused])).toEqual([
      ["notes.md", null],
      ["report.pages", "unsupported"],
      ["big.md", "too_large"],
      ["link.md", "unreadable"],
    ]);
    expect(JSON.stringify(job)).not.toContain("/docs");
  });

  test("a chosen folder is walked: its paths, its name, links and dot folders skipped (IM2)", async () => {
    const enc = (text: string) => ({ bytes: new TextEncoder().encode(text) });
    const env = setup({
      files: {
        "/v/Vault/a.md": enc("# A"),
        "/v/Vault/Notes/b.md": enc("# B"),
        "/v/Vault/Notes/pic.png": enc("png"),
        "/v/Vault/.obsidian/app.json": enc("{}"),
        "/v/Vault/.trash/old.md": enc("# Old"),
        "/v/Vault/escape.md": { bytes: new Uint8Array(1), link: true },
      },
      picks: ["/v/Vault"],
    });
    const job = await pickJob(env);
    expect(job.label).toBe("Vault");
    expect(job.sourceApp).toBe("obsidian");
    expect(job.files.map((f) => f.path)).toEqual([
      "a.md",
      "Notes/b.md",
      "Notes/pic.png",
    ]);
    expect(JSON.stringify(job)).not.toContain("/v/");
    const read = await env.handlers["import.read"](A, {
      jobId: job.jobId,
      index: 1,
    });
    expect(read).toMatchObject({ ok: true });
    await env.handlers["import.commit"](
      A,
      commitArgs(job.jobId, { index: 1, sourcePath: "Notes/b.md" }),
    );
    expect(env.seen.find((c) => c.op === "importDoc")?.args).toMatchObject({
      input: { sourcePath: "Notes/b.md", sourceApp: "obsidian" },
    });
  });

  test("a picked file's commit can't claim to be from a vault", async () => {
    const env = setup();
    const job = await pickJob(env);
    await env.handlers["import.commit"](
      A,
      commitArgs(job.jobId, { sourceApp: "obsidian" }),
    );
    expect(env.seen.find((c) => c.op === "importDoc")?.args).toMatchObject({
      input: { sourceApp: "file" },
    });
  });

  test("a zip commits once per document inside it, by path (IM2)", async () => {
    const env = setup({
      files: { "/docs/Export.zip": { bytes: new Uint8Array(30) } },
    });
    const job = await pickJob(env);
    expect(job.files[0].refused).toBeNull();
    const commit = (sourcePath: string | null) =>
      env.handlers["import.commit"](
        A,
        commitArgs(job.jobId, { sourcePath, sourceApp: "obsidian" }),
      );
    expect(await commit("a.md")).toMatchObject({ ok: true });
    expect(await commit("b.md")).toMatchObject({ ok: true });
    expect(await commit("a.md")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await commit(null)).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(
      env.seen
        .filter((c) => c.op === "importDoc")
        .map(
          (c) => (c.args as { input: { sourceApp: string } }).input.sourceApp,
        ),
    ).toEqual(["obsidian", "obsidian"]);
  });

  test("a window closed during a folder walk stops it and makes no job", async () => {
    let release: () => void = () => {};
    const env = setup({
      files: { "/v/Vault/a.md": { bytes: new TextEncoder().encode("# A") } },
      picks: ["/v/Vault"],
      readdirGate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const picking = env.handlers["dialog.import"](A, {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.ops.forgetWindow(A);
    release();
    expect(await picking).toEqual({ ok: true, value: null });
  });

  test("a window closed while the picked files are described makes no job", async () => {
    let release: () => void = () => {};
    const env = setup({
      files: { "/a.md": { bytes: new TextEncoder().encode("# A") } },
      picks: ["/a.md"],
      lstatGate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const picking = env.handlers["dialog.import"](A, {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.ops.forgetWindow(A);
    release();
    expect(await picking).toEqual({ ok: true, value: null });
  });

  test("a cancelled dialog makes no job", async () => {
    const env = setup({ picks: null });
    expect(await env.handlers["dialog.import"](A, {})).toEqual({
      ok: true,
      value: null,
    });
  });

  test("only the window that owns the job reads or commits it", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    const read = await env.handlers["import.read"](A, { jobId, index: 0 });
    expect(read.ok && new TextDecoder().decode(read.value as Uint8Array)).toBe(
      "# Notes",
    );
    expect(
      await env.handlers["import.read"](B, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(
      await env.handlers["import.commit"](B, commitArgs(jobId)),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(
      await env.handlers["import.read"](A, { jobId: LINEAGE, index: 0 }),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  test("a file swapped after the pick is refused at read, from one open", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    const read = () => env.handlers["import.read"](A, { jobId, index: 0 });
    // A symlink at the name: O_NOFOLLOW makes the open fail.
    env.files["/docs/notes.md"] = { bytes: new Uint8Array(1), link: true };
    expect(await read()).toMatchObject({ ok: false });
    // Another file (new inode), or a FIFO: refused before any read.
    env.files["/docs/notes.md"] = { bytes: new Uint8Array(1), ino: 2 };
    expect(await read()).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    env.files["/docs/notes.md"] = { bytes: new Uint8Array(1), fifo: true };
    expect(await read()).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(env.reads).toEqual([]);
    // Grown past the cap since the pick.
    env.files["/docs/notes.md"] = {
      bytes: new Uint8Array(MAX_IMPORT_MARKDOWN_BYTES + 1),
    };
    expect(await read()).toMatchObject({
      ok: false,
      error: { code: "import_too_large" },
    });
    expect(env.reads).toEqual([]);
  });

  test("a file still growing is read at most cap + 1 bytes and refused", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    env.files["/docs/notes.md"] = {
      bytes: new Uint8Array(10),
      grows: MAX_IMPORT_MARKDOWN_BYTES * 3,
    };
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({ ok: false, error: { code: "import_too_large" } });
    expect(env.reads).toEqual([
      { path: "/docs/notes.md", max: MAX_IMPORT_MARKDOWN_BYTES + 1 },
    ]);
  });

  test("two commits of the same file at once: only one passes", async () => {
    const env = setup({ lineageOwner: null });
    const { jobId } = await pickJob(env);
    const [first, second] = await Promise.all([
      env.handlers["import.commit"](A, commitArgs(jobId, { lineage: LINEAGE })),
      env.handlers["import.commit"](A, commitArgs(jobId, { lineage: LINEAGE })),
    ]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    expect(env.seen.filter((c) => c.op === "importDoc")).toHaveLength(1);
  });

  test("findSources asks storage for the hashes and answers its rows", async () => {
    const env = setup();
    expect(
      await env.handlers["import.findSources"](A, { hashes: ["a".repeat(64)] }),
    ).toEqual({
      ok: true,
      value: [
        { hash: "a".repeat(64), docId: DOC_ID, title: "Notes", importedAt: 1 },
      ],
    });
    expect(calls["import.findSources"].req({ hashes: ["nothex"] })).toBe(false);
  });

  test("a file commits once, as a new document from its file name", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    expect(await env.handlers["import.commit"](A, commitArgs(jobId))).toEqual({
      ok: true,
      value: { outcome: "imported", id: DOC_ID },
    });
    const imported = env.seen.find((c) => c.op === "importDoc");
    expect(imported?.args).toMatchObject({
      input: {
        title: "Notes",
        sourceName: "notes.md",
        sourcePath: "notes.md",
        sourceHash: null,
        sourceApp: "file",
        lineage: null,
      },
    });
    expect(
      await env.handlers["import.commit"](A, commitArgs(jobId)),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  test("a job lives on while it is used: each read restarts its time", async () => {
    const env = setup({
      files: {
        "/docs/a.md": { bytes: new TextEncoder().encode("# A") },
        "/docs/b.md": { bytes: new TextEncoder().encode("# B") },
      },
    });
    const { jobId } = await pickJob(env);
    const read = (index: number) =>
      env.handlers["import.read"](A, { jobId, index });
    env.advance(IMPORT_JOB_TTL_MS - 1000);
    expect(await read(0)).toMatchObject({ ok: true });
    env.advance(IMPORT_JOB_TTL_MS - 1000);
    expect(await read(1)).toMatchObject({ ok: true });
    env.advance(IMPORT_JOB_TTL_MS + 1);
    expect(await read(0)).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });

  test("a job expires", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    env.advance(IMPORT_JOB_TTL_MS + 1);
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });

  test("a closed window's jobs go", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    env.ops.forgetWindow(A);
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});

describe("opening a backup of a document you have", () => {
  const files = {
    "/b/Q4.tinydoc": {
      bytes: new Uint8Array(4),
      mtimeMs: Date.UTC(2026, 10, 12, 12),
    },
  };

  test("Open Current answers with the document and imports nothing", async () => {
    const env = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "current",
    });
    const { jobId } = await pickJob(env);
    expect(
      await env.handlers["import.commit"](
        A,
        commitArgs(jobId, { lineage: LINEAGE }),
      ),
    ).toEqual({ ok: true, value: { outcome: "existing", id: DOC_ID } });
    expect(env.asked).toEqual([
      { title: "Q4 plan", fileDate: files["/b/Q4.tinydoc"].mtimeMs },
    ]);
    expect(env.seen.some((c) => c.op === "importDoc")).toBe(false);
  });

  test("the header's save time is the backup's date; a file date says only that", async () => {
    const savedAt = new Date(2026, 10, 3, 9).getTime();
    const env = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "current",
    });
    const { jobId } = await pickJob(env);
    await env.handlers["import.commit"](
      A,
      commitArgs(jobId, { lineage: LINEAGE, savedAt }),
    );
    expect(env.asked).toEqual([{ title: "Q4 plan", savedAt }]);
    expect(backupMessage({ title: "Q4 plan", savedAt }, NOW)).toBe(
      "This is a backup of “Q4 plan” from 3 Nov.",
    );
    expect(
      backupMessage(
        { title: "", fileDate: new Date(2026, 10, 12).getTime() },
        NOW,
      ),
    ).toBe("This is a backup of “Untitled” (file dated 12 Nov).");
    expect(
      backupMessage(
        { title: "Q4 plan", savedAt: new Date(2025, 2, 4).getTime() },
        NOW,
      ),
    ).toBe("This is a backup of “Q4 plan” from 4 Mar 2025.");
  });

  test("a header date that can't be true falls back to the file's date", async () => {
    for (const savedAt of [NOW + 7 * 86_400_000, Date.UTC(2001, 0, 1)]) {
      const env = setup({
        files,
        lineageOwner: { id: DOC_ID, title: "Q4 plan" },
        backupChoice: "current",
      });
      const { jobId } = await pickJob(env);
      await env.handlers["import.commit"](
        A,
        commitArgs(jobId, { lineage: LINEAGE, savedAt }),
      );
      expect(env.asked).toEqual([
        { title: "Q4 plan", fileDate: files["/b/Q4.tinydoc"].mtimeMs },
      ]);
    }
  });

  test("a backup question that fails gives the file back", async () => {
    const env = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "throw",
    });
    const { jobId } = await pickJob(env);
    const args = commitArgs(jobId, { lineage: LINEAGE });
    expect(await env.handlers["import.commit"](A, args)).toMatchObject({
      ok: false,
    });
    // The claim was released: a retry reaches the question again instead
    // of a "forbidden" for a file already taken.
    expect(await env.handlers["import.commit"](A, args)).toMatchObject({
      ok: false,
    });
    expect(env.asked).toHaveLength(2);
  });

  test("Cancel releases the file for another try", async () => {
    const env = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "cancel",
    });
    const { jobId } = await pickJob(env);
    const args = commitArgs(jobId, { lineage: LINEAGE });
    expect(await env.handlers["import.commit"](A, args)).toEqual({
      ok: true,
      value: { outcome: "cancelled", id: null },
    });
    expect(await env.handlers["import.commit"](A, args)).toMatchObject({
      ok: true,
    });
  });

  test("Open as Separate Copy imports it; Cancel does nothing and can be retried", async () => {
    const env = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "cancel",
    });
    const { jobId } = await pickJob(env);
    expect(
      await env.handlers["import.commit"](
        A,
        commitArgs(jobId, { lineage: LINEAGE }),
      ),
    ).toEqual({ ok: true, value: { outcome: "cancelled", id: null } });
    expect(env.seen.some((c) => c.op === "importDoc")).toBe(false);

    const copy = setup({
      files,
      lineageOwner: { id: DOC_ID, title: "Q4 plan" },
      backupChoice: "copy",
    });
    const job = await pickJob(copy);
    expect(
      await copy.handlers["import.commit"](
        A,
        commitArgs(job.jobId, { lineage: LINEAGE }),
      ),
    ).toEqual({ ok: true, value: { outcome: "imported", id: DOC_ID } });
  });

  test("no document with that lineage: imported without asking", async () => {
    const env = setup({ files, lineageOwner: null });
    const { jobId } = await pickJob(env);
    await env.handlers["import.commit"](
      A,
      commitArgs(jobId, { lineage: LINEAGE }),
    );
    expect(env.asked).toEqual([]);
  });
});

describe("daily copies", () => {
  test("days come newest first; a day's state is read for one document", async () => {
    const env = setup();
    expect(await env.handlers["restore.listDays"](A, {})).toEqual({
      ok: true,
      value: ["2026-11-22", "2026-11-21", "2026-11-20"],
    });
    expect(
      await env.handlers["restore.readDay"](A, {
        date: "2026-11-21",
        docId: DOC_ID,
      }),
    ).toEqual({ ok: true, value: new Uint8Array([1, 2, 3]) });
    expect(
      await env.handlers["restore.readDay"](A, {
        date: "../../etc",
        docId: DOC_ID,
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
  });
});

describe("export and Show in Finder", () => {
  test("an export writes the file and its token reveals it, for that window only", async () => {
    const env = setup();
    const saved = await env.handlers["dialog.export"](A, {
      name: "../Q4: plan",
      format: "md",
      data: new Uint8Array([35]),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const value = saved.value as { saved: true; name: string; token: string };
    expect(value.name).toBe("Q4 plan.md");
    expect(Object.keys(env.written)).toEqual(["/out/Q4 plan.md"]);
    expect(
      await env.handlers["shell.reveal"](B, { token: value.token }),
    ).toEqual({
      ok: true,
      value: { shown: false },
    });
    expect(
      await env.handlers["shell.reveal"](A, { token: value.token }),
    ).toEqual({
      ok: true,
      value: { shown: true },
    });
    expect(env.revealed).toEqual(["/out/Q4 plan.md"]);
  });

  test("a .tinydoc gets the TINYDOC2 header with the stored lineage", async () => {
    const env = setup();
    const saved = await env.handlers["dialog.export"](A, {
      name: "Q4 plan",
      format: "tinydoc",
      data: new Uint8Array([9, 9]),
      docId: DOC_ID,
    });
    expect(saved.ok).toBe(true);
    const file = decodeTinydoc(
      env.written["/out/Q4 plan.tinydoc"] as Uint8Array,
    );
    expect(file.ok && file.file.header.lineage).toBe(LINEAGE);
    expect(file.ok && file.file.header.savedAt).toBe(NOW);
    expect(file.ok && [...file.file.state]).toEqual([9, 9]);
    expect(env.seen.find((c) => c.op === "docIdentity")?.args).toEqual({
      docId: DOC_ID,
    });
    // A .tinydoc export must say which document it is.
    expect(
      calls["dialog.export"].req({
        name: "x",
        format: "tinydoc",
        data: new Uint8Array(),
      }),
    ).toBe(false);
  });

  test("a cancelled save writes nothing; a failed write is an error", async () => {
    const cancelled = setup({ savePath: null });
    expect(
      await cancelled.handlers["dialog.export"](A, {
        name: "x",
        format: "tinydoc",
        data: new Uint8Array(1),
        docId: DOC_ID,
      }),
    ).toEqual({ ok: true, value: { saved: false } });
    const full = setup({ writeError: "ENOSPC" });
    expect(
      await full.handlers["dialog.export"](A, {
        name: "x",
        format: "md",
        data: new Uint8Array(1),
      }),
    ).toMatchObject({ ok: false, error: { code: "disk_full" } });
  });

  test("the library folder can be shown; nothing else without a token", async () => {
    const env = setup();
    expect(
      await env.handlers["shell.reveal"](A, { target: "library" }),
    ).toEqual({
      ok: true,
      value: { shown: true },
    });
    expect(env.revealed).toEqual(["/lib/library"]);
  });
});

describe("guards", () => {
  test("shell.reveal takes exactly one of target and token", () => {
    const guard = calls["shell.reveal"].req;
    expect(guard({ target: "library" })).toBe(true);
    expect(guard({ token: LINEAGE })).toBe(true);
    expect(guard({})).toBe(false);
    expect(guard({ target: "library", token: LINEAGE })).toBe(false);
    expect(guard({ target: "/etc" })).toBe(false);
    expect(guard({ path: "/etc/passwd" })).toBe(false);
  });

  test("import.commit refuses paths, oversized states and extra keys", () => {
    const guard = calls["import.commit"].req;
    const good = commitArgs(LINEAGE);
    expect(guard(good)).toBe(true);
    expect(guard({ ...good, path: "/etc/passwd" })).toBe(false);
    expect(guard({ ...good, lineage: "x" })).toBe(false);
    expect(guard({ ...good, index: 10_000 })).toBe(false);
    expect(guard({ ...good, sourceHash: "../x" })).toBe(false);
    expect(guard({ ...good, sourcePath: "x".repeat(1025) })).toBe(false);
    expect(
      guard({ ...good, sourcePath: "Notes/a.md", sourceHash: "a".repeat(64) }),
    ).toBe(true);
    expect(guard({ ...good, tags: Array(21).fill("t") })).toBe(false);
    expect(
      guard({ ...good, state: new Uint8Array(MAX_IMPORT_STATE_BYTES + 1) }),
    ).toBe(false);
  });

  test("dialog.export accepts only the export formats", () => {
    const guard = calls["dialog.export"].req;
    expect(guard({ name: "a", format: "md", data: new Uint8Array() })).toBe(
      true,
    );
    expect(guard({ name: "a", format: "exe", data: new Uint8Array() })).toBe(
      false,
    );
  });

  test("without file operations (the dev host) the channels are forbidden", async () => {
    const { handlers } = createDocHandlers({
      registry: new OpenDocRegistry(),
      call: (async () => null) as unknown as StorageCall,
      focusWindow: () => undefined,
      windowDoc: () => null,
    });
    expect(await handlers["dialog.import"](A, {})).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});

describe("helpers", () => {
  test("main's extensions are importable kinds, with lib/import's caps", () => {
    for (const ext of LIB_IMPORT_EXTENSIONS)
      expect<string[]>([...IMPORT_EXTENSIONS]).toContain(ext);
    for (const ext of IMPORT_EXTENSIONS)
      expect(importCapFor(`a.${ext}`)).toBe(
        MAX_BYTES_BY_KIND[entryKindOf(`a.${ext}`) as "image"],
      );
    expect(importCapFor("a.tinydoc")).toBe(MAX_IMPORT_STATE_BYTES);
    expect(importCapFor("a.MD")).toBe(MAX_IMPORT_MARKDOWN_BYTES);
    expect(importCapFor("a.txt")).toBe(MAX_IMPORT_TEXT_BYTES);
    expect(importCapFor("a.html")).toBeNull();
  });

  test("export names are one clean path component", () => {
    expect(safeExportName("../../etc/passwd", "md")).toBe("etc passwd.md");
    expect(safeExportName("  .hidden. ", "tinydoc")).toBe("hidden.tinydoc");
    expect(safeExportName("a‮b\u0000", "md")).toBe("ab.md");
    expect(safeExportName("", "md")).toBe("Untitled.md");
    expect(safeExportName("notes.md", "md")).toBe("notes.md");
    expect(safeExportName("x".repeat(400), "md").length).toBe(255);
  });

  test("shortDate is the UX copy's day and month", () => {
    expect(shortDate(new Date(2026, 10, 12, 9).getTime(), NOW)).toBe("12 Nov");
    expect(shortDate(new Date(2025, 11, 31).getTime(), NOW)).toBe(
      "31 Dec 2025",
    );
  });
});
