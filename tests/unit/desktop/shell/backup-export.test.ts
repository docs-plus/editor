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
    render: async ({ tags }) => `# doc\n\ntags: ${tags.join(",")}\n`,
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
        return "# doc\n";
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
      exported: 2,
      total: 5,
    });
    expect(stops).toBeGreaterThanOrEqual(1);
    const folder = job.status().folder as string;
    expect(readdirSync(folder)).toHaveLength(4);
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
      problem: null,
    };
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
