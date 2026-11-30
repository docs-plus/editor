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
  MAX_IMPORT_STATE_BYTES,
  MAX_IMPORT_TEXT_BYTES,
} from "@/desktop/shared/limits";
import { IMPORT_EXTENSIONS as LIB_IMPORT_EXTENSIONS } from "@/lib/import/single-file";
import { decodeTinydoc } from "@/lib/tinydoc/format";

const A = 1;
const B = 2;
const LINEAGE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const DOC_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

type FakeFile = {
  bytes: Uint8Array;
  link?: boolean;
  real?: string;
  mtimeMs?: number;
};

function setup(
  over: {
    files?: Record<string, FakeFile>;
    picks?: string[] | null;
    savePath?: string | null;
    backupChoice?: BackupChoice;
    lineageOwner?: { id: string; title: string } | null;
    writeError?: string;
  } = {},
) {
  const files: Record<string, FakeFile> = over.files ?? {
    "/docs/notes.md": { bytes: new TextEncoder().encode("# Notes") },
  };
  let now = 1_000_000;
  const calls_: Array<{ op: string; args: unknown }> = [];
  const revealed: string[] = [];
  const written: Record<string, Uint8Array> = {};
  const asked: Array<{ title: string; fileDate: number }> = [];
  const call = (async (op: string, args: unknown) => {
    calls_.push({ op, args });
    if (op === "findLineage") return over.lineageOwner ?? null;
    if (op === "importDoc")
      return { id: DOC_ID, linkKey: "x", lineage: LINEAGE, rev: 1 };
    if (op === "listDailyCopies")
      return ["2026-11-20", "2026-11-22", "2026-11-21"];
    if (op === "readDailyCopy") return new Uint8Array([1, 2, 3]);
    if (op === "docIdentity") return { lineage: LINEAGE, schema: 0 };
    throw Object.assign(new Error("nope"), { code: "not_found" });
  }) as StorageCall;
  const stat = (path: string): FileStat => {
    const file = files[path];
    if (!file) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return {
      isFile: true,
      isSymbolicLink: Boolean(file.link),
      size: file.bytes.byteLength,
      mtimeMs: file.mtimeMs ?? 0,
    };
  };
  const deps: FileOpsDeps = {
    call,
    fs: {
      lstat: async (path) => stat(path),
      realpath: async (path) => {
        stat(path);
        return files[path]?.real ?? path;
      },
      readFile: async (path) => {
        const file = files[path];
        if (!file) throw new Error("ENOENT");
        return file.bytes;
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
      return over.backupChoice ?? "copy";
    },
    reveal: (path) => revealed.push(path),
    libraryDir: "/lib/library",
    baseName: (path) => path.slice(path.lastIndexOf("/") + 1),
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
  folderId: null,
  ...over,
});

async function pickJob(env: ReturnType<typeof setup>, windowId = A) {
  const picked = await env.handlers["dialog.import"](windowId, {});
  if (!picked.ok || !picked.value) throw new Error("no job");
  return picked.value as {
    jobId: string;
    files: { name: string; refused: string | null }[];
  };
}

describe("import jobs", () => {
  test("a pick gives base names and refusals, never a path", async () => {
    const env = setup({
      files: {
        "/docs/notes.md": { bytes: new Uint8Array(10) },
        "/docs/report.docx": { bytes: new Uint8Array(10) },
        "/docs/big.md": { bytes: new Uint8Array(MAX_IMPORT_TEXT_BYTES + 1) },
        "/docs/link.md": { bytes: new Uint8Array(1), link: true },
      },
    });
    const job = await pickJob(env);
    expect(job.files.map((f) => [f.name, f.refused])).toEqual([
      ["notes.md", null],
      ["report.docx", "unsupported"],
      ["big.md", "too_large"],
      ["link.md", "unreadable"],
    ]);
    expect(JSON.stringify(job)).not.toContain("/docs");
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

  test("a file swapped for a link, or grown past the cap, is refused at read", async () => {
    const env = setup();
    const { jobId } = await pickJob(env);
    env.files["/docs/notes.md"] = { bytes: new Uint8Array(1), link: true };
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    env.files["/docs/notes.md"] = {
      bytes: new Uint8Array(1),
      real: "/etc/x.md",
    };
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    env.files["/docs/notes.md"] = {
      bytes: new Uint8Array(MAX_IMPORT_TEXT_BYTES + 1),
    };
    expect(
      await env.handlers["import.read"](A, { jobId, index: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "import_too_large" },
    });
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
      input: { title: "Notes", sourceName: "notes.md", lineage: null },
    });
    expect(
      await env.handlers["import.commit"](A, commitArgs(jobId)),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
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
    expect(guard({ ...good, index: 100 })).toBe(false);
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
  test("main's extension list matches lib/import's", () => {
    expect<string[]>([...IMPORT_EXTENSIONS].sort()).toEqual(
      [...LIB_IMPORT_EXTENSIONS].sort(),
    );
    expect(importCapFor("a.tinydoc")).toBe(MAX_IMPORT_STATE_BYTES);
    expect(importCapFor("a.MD")).toBe(MAX_IMPORT_TEXT_BYTES);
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
    expect(shortDate(new Date(2026, 10, 12, 9).getTime())).toBe("12 Nov");
  });
});
