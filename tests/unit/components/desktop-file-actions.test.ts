/**
 * The desktop window's file flows (P2.8b) over a fake `DesktopFiles`:
 * import through the engine's desktop host, the export request, the snapshot days
 * and the inert preview, and the row menu's file entries.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  exportRequest,
  loadSnapshotDays,
  renderPreview,
  revealLabel,
} from "@/components/desktop/file-actions";
import {
  desktopImportSource,
  desktopImportTarget,
} from "@/components/desktop/import-host";
import { itemMenuEntries } from "@/components/library/item-menu";
import type { LibraryActions } from "@/components/library/library-context";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import type { Converter } from "@/lib/import/convert-client";
import { convertDocument } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { preflightImport, runImport } from "@/lib/import/engine";
import { IMPORT_LIMITS } from "@/lib/import/manifest";
import { reportLines } from "@/lib/import/report";
import { convertImportFile } from "@/lib/import/single-file";
import type {
  DesktopFiles,
  ImportCommit,
  ImportJob,
} from "@/lib/platform/desktop-files";
import type { LibraryIndexSnapshot } from "@/lib/platform/document-index";

const enc = (text: string) => new TextEncoder().encode(text);

/** The worker's job, run here: the worker itself is covered in lib/import. */
const inThread: Converter = {
  convert: async (name, bytes) => convertImportFile(name, bytes),
  convertDocument: async (name, bytes) => convertDocument(name, bytes),
  encodeDocument: async (json, title) => encodeDraftJson(json, title),
  dispose: () => undefined,
};

function stateOf(title: string, body: string): Uint8Array {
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

function fakeFiles(over: Partial<DesktopFiles> = {}) {
  const commits: ImportCommit[] = [];
  const files: DesktopFiles = {
    pickImport: async () => null,
    pickImportFolder: async () => null,
    read: async (_job, index) =>
      index === 0 ? enc("# Notes\n\nHello") : enc("\u0000binary"),
    commit: async (_job, index, doc) => {
      commits.push(doc);
      return { outcome: "imported", id: `doc-${index}` };
    },
    listDays: async () => [],
    readDay: async () => {
      throw Object.assign(new Error("x"), { code: "not_found" });
    },
    exportFile: async () => ({ saved: false }),
    reveal: async () => true,
    findSources: async () => [],
    takeOffered: async () => [],
    onImportRequested: () => () => undefined,
    ...over,
  };
  return { files, commits };
}

const file = (
  index: number,
  name: string,
  size: number,
  refused: ImportJob["files"][number]["refused"] = null,
) => ({ index, name, path: name, size, modifiedAt: null, refused });

const JOB: ImportJob = {
  jobId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  label: null,
  total: 4,
  totalAtLeast: false,
  sourceApp: "file",
  files: [
    file(0, "notes.md", 15),
    file(1, "bad.md", 8),
    file(2, "report.docx", 2),
    file(3, "huge.md", 14 * 1024 * 1024, "too_large"),
  ],
};

describe("import through the engine (IM1)", () => {
  const target = (files: DesktopFiles) =>
    desktopImportTarget({
      files,
      jobId: JOB.jobId,
      index: {
        snapshot: () => ({ folders: [] }) as unknown as LibraryIndexSnapshot,
        createFolder: () => null,
      },
      written: async () => undefined,
    });

  test("each file is read, converted in the worker, committed with its path and hash; problems are reported", async () => {
    const { files, commits } = fakeFiles();
    const source = desktopImportSource(files, JOB);
    const preflight = await preflightImport(source, target(files), {
      limits: IMPORT_LIMITS.desktop,
      docx: false,
    });
    expect(preflight.documents.map((d) => d.entry.path)).toEqual([
      "notes.md",
      "bad.md",
    ]);
    const report = await runImport({
      source,
      target: target(files),
      converter: inThread,
      preflight,
      folderId: "folder-1",
      reimport: false,
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      title: "Notes",
      folderId: "folder-1",
      lineage: null,
      sourcePath: "notes.md",
    });
    expect(commits[0].sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.imported.map((d) => d.id)).toEqual(["doc-0"]);
    expect(report.skipped.map((f) => [f.path, f.reason]).sort()).toEqual([
      ["bad.md", "corrupt"],
      ["huge.md", "too_large"],
      ["report.docx", "docx_off"],
    ]);
    expect(reportLines(report)).toMatchObject({
      title: "Imported 1 of 4 files.",
      notImported: expect.arrayContaining([
        "report.docx: Word files can't be imported yet.",
        "huge.md: too large to import (14 MB; the limit is 1 MB).",
        "bad.md: couldn't be read as text.",
      ]),
    });
  });

  test("a file imported before is found by its hash and skipped", async () => {
    const { files, commits } = fakeFiles({
      findSources: async (hashes) =>
        hashes.map((hash) => ({
          hash,
          docId: "old",
          title: "Notes",
          importedAt: 0,
        })),
    });
    const job: ImportJob = { ...JOB, files: [JOB.files[0]] };
    const source = desktopImportSource(files, job);
    const preflight = await preflightImport(source, target(files), {
      limits: IMPORT_LIMITS.desktop,
      docx: false,
    });
    expect(preflight.duplicates).toBe(1);
    const report = await runImport({
      source,
      target: target(files),
      converter: inThread,
      preflight,
      folderId: null,
      reimport: false,
    });
    expect(commits).toHaveLength(0);
    expect(report.duplicates).toBe(1);
  });
});

describe("exportRequest", () => {
  test("Markdown carries front matter; .tinydoc a fresh state and the id", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stateOf("Q4 plan", "Ship"));
    const meta = {
      title: "Q4 plan",
      tags: ["work"],
      createdAt: null,
      modifiedAt: null,
    };
    const md = exportRequest("id-1", doc, "md", meta);
    expect(new TextDecoder().decode(md.data)).toContain("Ship");
    expect(new TextDecoder().decode(md.data)).toContain("work");
    expect("docId" in md).toBe(false);
    const tiny = exportRequest("id-1", doc, "tinydoc", meta);
    expect(tiny).toMatchObject({
      name: "Q4 plan",
      format: "tinydoc",
      docId: "id-1",
    });
    const back = new Y.Doc();
    Y.applyUpdate(back, tiny.data);
    expect(back.getXmlFragment("default").toString()).toContain("Ship");
    doc.destroy();
    back.destroy();
  });
});

describe("snapshots", () => {
  test("days are read newest first; unchanged and missing days are marked", async () => {
    const states: Record<string, Uint8Array> = {
      "2026-11-22": stateOf("A", "new"),
      "2026-11-21": stateOf("A", "old"),
      "2026-11-20": stateOf("A", "old"),
    };
    const { files } = fakeFiles({
      listDays: async () => [...Object.keys(states), "2026-11-19"],
      readDay: async (date) => {
        const state = states[date];
        if (!state) throw Object.assign(new Error("x"), { code: "not_found" });
        return state;
      },
    });
    const days = await loadSnapshotDays(files, "doc");
    expect(days.map((d) => [d.date, d.json !== null, d.unchanged])).toEqual([
      ["2026-11-22", true, false],
      ["2026-11-21", true, false],
      ["2026-11-20", true, true],
      ["2026-11-19", false, false],
    ]);
  });

  test("the preview is inert: no links, no remote media, nothing editable", () => {
    const container = document.createElement("div");
    renderPreview(
      {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "T" }],
          },
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "link",
                marks: [
                  { type: "hyperlink", attrs: { href: "https://example.com" } },
                ],
              },
            ],
          },
          {
            type: "image",
            attrs: { src: "https://example.com/a.png", alt: "Cat" },
          },
        ],
      },
      container,
    );
    expect(container.textContent).toContain("link");
    expect(container.querySelector("[href], [src], img, iframe")).toBeNull();
    expect(container.textContent).toContain("[Image: Cat]");
  });

  test("the reveal label follows the OS", () => {
    expect(revealLabel("Macintosh")).toBe("Show in Finder");
    expect(revealLabel("Windows NT")).toBe("Show in File Explorer");
    expect(revealLabel("X11; Linux")).toBe("Show in Files");
  });
});

describe("row menu file entries", () => {
  const snapshot = {
    ready: true,
    items: [{ id: "d1", title: "Doc", createdAt: 0 }],
    folders: [],
    tags: [],
  } as unknown as LibraryIndexSnapshot;
  const actions = new Proxy(
    {},
    { get: () => () => undefined },
  ) as LibraryActions;

  test("appear only where the host offers them", () => {
    const calls: string[] = [];
    const docEntries = itemMenuEntries(
      { kind: "doc", id: "d1" },
      snapshot,
      actions,
      {
        pinnedRow: false,
        mac: true,
        fileActions: {
          exportDocument: (id, format) => calls.push(`${id}:${format}`),
          openSnapshots: (id) => calls.push(`snap:${id}`),
          importFiles: (folder) => calls.push(`import:${folder}`),
        },
      },
    );
    const ids = docEntries.map((entry) => entry?.id ?? "-");
    expect(ids).toContain("export-md");
    expect(ids).toContain("export-tinydoc");
    expect(ids).toContain("snapshots");
    expect(ids.at(-1)).toBe("trash");
    for (const entry of docEntries)
      if (entry && ["export-md", "snapshots"].includes(entry.id)) entry.run();
    expect(calls).toEqual(["d1:md", "snap:d1"]);

    const folderEntries = itemMenuEntries(
      { kind: "folder", id: "f1" },
      snapshot,
      actions,
      {
        pinnedRow: false,
        mac: true,
        fileActions: {
          importFiles: (folder) => calls.push(`import:${folder}`),
        },
      },
    );
    folderEntries.find((entry) => entry?.id === "import")?.run();
    expect(calls.at(-1)).toBe("import:f1");

    const plain = itemMenuEntries(
      { kind: "doc", id: "d1" },
      snapshot,
      actions,
      {
        pinnedRow: false,
        mac: true,
      },
    );
    expect(plain.some((entry) => entry?.id.startsWith("export"))).toBe(false);
  });
});
