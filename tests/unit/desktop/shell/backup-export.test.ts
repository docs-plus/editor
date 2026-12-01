/**
 * Export all… (P2.9b follow-up; UX §5.4): every document in the library
 * (not the Trash) as a `.md` and a `.tinydoc` in a new, uniquely named
 * folder inside the pick, names unique per export, images once, progress
 * while it runs, a cancel that stops between documents and keeps what was
 * written, and a folder that can't be written reported, not thrown.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { exportLine } from "@/components/settings/panes/storage-pane";
import { BackupWorkerClient } from "@/desktop/main/backup/backup-worker-client";
import {
  createExportAll,
  type ExportAllDeps,
} from "@/desktop/main/backup/export-all";
import { exportFolderName, exportStem } from "@/desktop/main/backup/names";
import { nodeBackupFs } from "@/desktop/main/backup/node-backup-fs";
import type { StorageCall } from "@/desktop/main/doc-handlers";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const WORKER = join(
  import.meta.dir,
  "../../../../desktop/backup-thread/worker.ts",
);

function state(title: string, body: string): Uint8Array {
  const doc = jsonToYDoc({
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
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

let temp: ReturnType<typeof createTempDir>;
let library: Library;
let picked: string;
const NOW = new Date(2026, 10, 15, 9, 0).getTime();

beforeEach(() => {
  temp = createTempDir();
  library = openTestLibrary(
    join(temp.dir, "lib"),
    createTestHost(createClock()),
  );
  picked = join(temp.dir, "Desktop");
  mkdirSync(picked);
});

afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

const call: StorageCall = (async (op: string, args: unknown) => {
  const result = dispatch(library, { id: 1, op, args } as StorageRequest);
  if (!result.ok) throw Object.assign(new Error("storage"), result.error);
  return result.value;
}) as StorageCall;

function add(title: string, body = "Body.") {
  return library.importDoc(
    {
      title,
      folderId: null,
      schema: 0,
      lineage: null,
      tags: ["work"],
      createdAt: null,
      modifiedAt: null,
      sourceName: null,
    },
    state(title, body),
  ).id;
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

function exporter(over: Partial<ExportAllDeps> = {}) {
  return createExportAll({
    call,
    fs: nodeBackupFs,
    render: async ({ tags }) => ({
      markdown: `# doc\n\ntags: ${tags.join(",")}\n`,
      hexes: [],
    }),
    stopRender: () => undefined,
    now: () => NOW,
    log: () => undefined,
    ...over,
  });
}

describe("names", () => {
  test("export stems are the clean title, unique per export", () => {
    const taken = new Set<string>();
    expect(exportStem("Q4 plan", taken)).toBe("Q4 plan");
    expect(exportStem("q4 PLAN", taken)).toBe("q4 PLAN (2)");
    expect(exportStem("Q4 plan", taken)).toBe("Q4 plan (3)");
    expect(exportStem("../../etc", taken)).toBe("etc");
    expect(exportStem("", taken)).toBe("Untitled");
  });

  test("the export folder is dated and never an existing one", () => {
    expect(exportFolderName(NOW)).toBe("TinyDocy Export 15 Nov");
    expect(exportFolderName(NOW, ["TinyDocy Export 15 Nov", "notes.txt"])).toBe(
      "TinyDocy Export 15 Nov (2)",
    );
  });
});

describe("createExportAll", () => {
  test("writes every live document, not the Trash, into a new folder", async () => {
    add("Q4 plan");
    add("Q4 plan", "A second one.");
    const trashed = add("Old");
    library.trashDoc(trashed);
    mkdirSync(join(picked, "TinyDocy Export 15 Nov"));
    const job = exporter();
    expect(job.start(picked)).toBe(true);
    expect(job.start(picked)).toBe(false);
    await until(() => !job.status().running);
    const status = job.status();
    const folder = join(picked, "TinyDocy Export 15 Nov (2)");
    expect(status).toMatchObject({
      done: 2,
      total: 2,
      folder,
      result: { outcome: "done", exported: 2, total: 2, markdownFailed: 0 },
    });
    expect(readdirSync(folder).sort()).toEqual([
      "Q4 plan (2).md",
      "Q4 plan (2).tinydoc",
      "Q4 plan.md",
      "Q4 plan.tinydoc",
    ]);
    // The earlier export folder is untouched.
    expect(readdirSync(join(picked, "TinyDocy Export 15 Nov"))).toEqual([]);
    expect(readFileSync(join(folder, "Q4 plan.md"), "utf8")).toContain(
      "tags: work",
    );
    const decoded = decodeTinydoc(
      new Uint8Array(readFileSync(join(folder, "Q4 plan.tinydoc"))),
    );
    expect(decoded.ok).toBe(true);
  });

  test("long and CJK titles export; a file that can't be written is counted, not fatal (#250 review)", async () => {
    add("x".repeat(250));
    add("文".repeat(200));
    add("Fine");
    let writes = 0;
    const job = exporter({
      fs: {
        ...nodeBackupFs,
        // The third document's .tinydoc fails (not a folder problem).
        writeAtomic: async (path, data) => {
          writes += 1;
          if (writes === 5)
            throw Object.assign(new Error("name"), { code: "ENAMETOOLONG" });
          return nodeBackupFs.writeAtomic(path, data);
        },
      },
    });
    job.start(picked);
    await until(() => !job.status().running);
    expect(job.status().result).toMatchObject({
      outcome: "done",
      exported: 2,
      failed: 1,
      total: 3,
    });
    for (const name of readdirSync(job.status().folder as string))
      expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
  });

  test("real long and CJK titles write without ENAMETOOLONG", async () => {
    add("y".repeat(250));
    add("字".repeat(200));
    const job = exporter();
    job.start(picked);
    await until(() => !job.status().running);
    expect(job.status().result).toMatchObject({
      outcome: "done",
      exported: 2,
      failed: 0,
    });
  });

  test("an export folder that appears meanwhile is never written into (EEXIST)", async () => {
    add("Doc");
    let first = true;
    const job = exporter({
      fs: {
        ...nodeBackupFs,
        // Another export made the same name between the listing and now.
        makeDir: async (path) => {
          if (first) {
            first = false;
            mkdirSync(path);
          }
          return nodeBackupFs.makeDir(path);
        },
      },
    });
    job.start(picked);
    await until(() => !job.status().running);
    expect(job.status().folder).toBe(
      join(picked, "TinyDocy Export 15 Nov (2)"),
    );
    expect(readdirSync(join(picked, "TinyDocy Export 15 Nov"))).toEqual([]);
  });

  test("a cancel before anything is written leaves no folder; none renders after a cancel", async () => {
    add("A");
    add("B");
    let renders = 0;
    const job = exporter({
      render: async () => {
        renders += 1;
        return { markdown: "# a\n", hexes: [] };
      },
    });
    job.start(picked);
    job.cancel();
    await until(() => !job.status().running);
    expect(job.status().result?.outcome).toBe("cancelled");
    expect(readdirSync(picked)).toEqual([]);
    expect(renders).toBe(0);
  });

  test("a cancel while the folder is being made removes it again", async () => {
    add("A");
    let job: ReturnType<typeof exporter> | null = null;
    job = exporter({
      fs: {
        ...nodeBackupFs,
        makeDir: async (path) => {
          await nodeBackupFs.makeDir(path);
          job?.cancel();
        },
      },
    });
    job.start(picked);
    await until(() => !job?.status().running);
    expect(job.status().result?.outcome).toBe("cancelled");
    expect(readdirSync(picked)).toEqual([]);
  });

  test("a document deleted meanwhile is skipped; any other storage failure ends the export", async () => {
    const gone = add("Gone");
    add("Kept");
    const failing = (code: string) =>
      ((op: string, args: { docId?: string }) =>
        op === "stateOf" && args.docId === gone
          ? Promise.reject(Object.assign(new Error(code), { code }))
          : call(op as never, args as never)) as StorageCall;
    const skip = exporter({ call: failing("not_found") });
    skip.start(picked);
    await until(() => !skip.status().running);
    expect(skip.status().result).toMatchObject({
      outcome: "done",
      exported: 1,
      skipped: 1,
    });
    const broken = exporter({ call: failing("worker_restarting") });
    broken.start(picked);
    await until(() => !broken.status().running);
    expect(broken.status().result?.outcome).toBe("failed");
  });

  test("cancel stops between documents and keeps what was written", async () => {
    for (let i = 0; i < 5; i += 1) add(`Doc ${i}`);
    let stops = 0;
    let release: () => void = () => undefined;
    let renders = 0;
    const job = exporter({
      render: async () => {
        renders += 1;
        if (renders === 2)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return { markdown: "# doc\n", hexes: [] };
      },
      stopRender: () => {
        stops += 1;
      },
    });
    job.start(picked);
    await until(() => renders === 2);
    expect(job.status()).toMatchObject({ running: true, done: 1, total: 5 });
    job.cancel();
    release();
    await until(() => !job.status().running);
    expect(job.status().result).toMatchObject({
      outcome: "cancelled",
      // The document rendering when Cancel came is not written.
      exported: 1,
      total: 5,
    });
    expect(stops).toBeGreaterThanOrEqual(1);
    const folder = job.status().folder as string;
    expect(readdirSync(folder)).toHaveLength(2);
  });

  test("cancel stops a document the real thread is still rendering", async () => {
    add("Long", "word ".repeat(200_000));
    const worker = new BackupWorkerClient(WORKER);
    const job = exporter({
      render: (input) => worker.render(input),
      stopRender: () => worker.stop(),
    });
    job.start(picked);
    await until(() => job.status().total === 1);
    job.cancel();
    await until(() => !job.status().running);
    expect(job.status().result?.outcome).toBe("cancelled");
    worker.stop();
  });

  test("a folder that can't be written is reported, not thrown", async () => {
    add("Doc");
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    chmodSync(picked, 0o500);
    try {
      const job = exporter();
      job.start(picked);
      await until(() => !job.status().running);
      expect(job.status().result).toMatchObject({
        outcome: "failed",
        problem: "permission",
      });
    } finally {
      chmodSync(picked, 0o700);
    }
  });
});

describe("exportLine (UX §5.4 copy)", () => {
  const base = {
    running: false,
    done: 0,
    total: 0,
    folder: "~/Desktop/TinyDocy Export 15 Nov",
    result: null,
  };
  test("progress, summary, stop and failure", () => {
    expect(exportLine({ ...base, running: true })).toBe(
      "Preparing the export…",
    );
    expect(exportLine({ ...base, running: true, done: 37, total: 214 })).toBe(
      "Exporting 37 of 214…",
    );
    expect(exportLine(base)).toBeNull();
    const result = {
      outcome: "done" as const,
      exported: 214,
      total: 214,
      markdownFailed: 0,
      failed: 0,
      skipped: 0,
      problem: null,
    };
    expect(
      exportLine({ ...base, result: { ...result, failed: 2, skipped: 1 } }),
    ).toBe(
      "Exported 214 documents to ~/Desktop/TinyDocy Export 15 Nov. 2 documents couldn't be written at all. 1 document was deleted while exporting.",
    );
    expect(exportLine({ ...base, result })).toBe(
      "Exported 214 documents to ~/Desktop/TinyDocy Export 15 Nov.",
    );
    expect(
      exportLine({ ...base, result: { ...result, markdownFailed: 1 } }),
    ).toBe(
      "Exported 214 documents to ~/Desktop/TinyDocy Export 15 Nov. 1 document couldn't be written as Markdown; its .tinydoc file is there.",
    );
    expect(
      exportLine({
        ...base,
        result: { ...result, outcome: "cancelled", exported: 37 },
      }),
    ).toBe(
      "Export stopped. 37 of 214 documents were exported to ~/Desktop/TinyDocy Export 15 Nov.",
    );
    expect(
      exportLine({
        ...base,
        folder: null,
        result: {
          ...result,
          outcome: "failed",
          exported: 0,
          problem: "permission",
        },
      }),
    ).toBe(
      "Couldn't export to the folder you chose. Reason: TinyDocy isn't allowed to write to this folder.",
    );
  });
});
