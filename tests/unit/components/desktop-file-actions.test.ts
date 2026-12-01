/**
 * The desktop window's file flows (P2.8b) over a fake `DesktopFiles`:
 * the import loop and its report, the export request, the snapshot days
 * and the inert preview, and the row menu's file entries.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  copyMarkdown,
  exportedMessage,
  exportRequest,
  importedMessage,
  loadSnapshotDays,
  problemMessage,
  renderPreview,
  revealLabel,
  runImportJob,
  sharedMessage,
  tooLargeMessage,
} from "@/components/desktop/file-actions";
import { itemMenuEntries } from "@/components/library/item-menu";
import type { LibraryActions } from "@/components/library/library-context";
import { sha256Hex } from "@/lib/assets/hash";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import type { Converter } from "@/lib/import/convert-client";
import { convertImportFile } from "@/lib/import/single-file";
import type {
  DesktopFiles,
  ImportCommit,
  ImportJob,
} from "@/lib/platform/desktop-files";
import type { LibraryIndexSnapshot } from "@/lib/platform/document-index";
import { buildPng } from "@/tests/helpers/image-bytes";

const enc = (text: string) => new TextEncoder().encode(text);

/** The worker's job, run here: the worker itself is covered in lib/import. */
const inThread: Converter = {
  convert: async (name, bytes) => convertImportFile(name, bytes),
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
    shareFile: async () => ({ shown: false, missingImages: 0 }),
    reveal: async () => true,
    takeOffered: async () => [],
    onImportRequested: () => () => undefined,
    ...over,
  };
  return { files, commits };
}

const JOB: ImportJob = {
  jobId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  files: [
    { index: 0, name: "notes.md", size: 15, refused: null },
    { index: 1, name: "bad.md", size: 8, refused: null },
    { index: 2, name: "report.docx", size: 2, refused: "unsupported" },
    { index: 3, name: "huge.md", size: 14 * 1024 * 1024, refused: "too_large" },
  ],
};

describe("runImportJob", () => {
  test("commits what converts and reports the rest, with UX copy", async () => {
    const { files, commits } = fakeFiles();
    const outcome = await runImportJob(files, JOB, "folder-1", inThread);
    expect(outcome.imported).toEqual([{ id: "doc-0", name: "notes.md" }]);
    expect(commits[0]).toMatchObject({
      title: "Notes",
      folderId: "folder-1",
      lineage: null,
    });
    expect(outcome.problems).toEqual([
      { name: "bad.md", message: "This file couldn't be read as text." },
      {
        name: "report.docx",
        message: "This file type isn't supported. Use .md, .txt or .tinydoc.",
      },
      {
        name: "huge.md",
        message: "Too large to import (14 MB; the limit is 1 MB).",
      },
    ]);
    expect(importedMessage(outcome)).toBe(
      "Imported “notes.md”. The original file isn't changed.",
    );
  });

  test("a refused commit is reported by its code; Open Current is kept apart", async () => {
    const { files } = fakeFiles({
      commit: async (_job, index) => {
        if (index === 1)
          throw Object.assign(new Error("x"), { code: "unknown_schema" });
        return { outcome: "existing", id: "had-it" };
      },
      read: async () => enc("# A"),
    });
    const outcome = await runImportJob(
      files,
      { jobId: JOB.jobId, files: JOB.files.slice(0, 2) },
      null,
      inThread,
    );
    expect(outcome.existing).toEqual(["had-it"]);
    expect(outcome.imported).toEqual([]);
    expect(outcome.problems).toEqual([
      {
        name: "bad.md",
        message: "Made with a newer TinyDocy. Update to import it.",
      },
    ]);
    expect(importedMessage(outcome)).toBeNull();
  });

  test("problem copy for a damaged .tinydoc", () => {
    expect(problemMessage({ name: "a.tinydoc", size: 1 }, "corrupt")).toBe(
      "This file is damaged or isn't a TinyDocy document.",
    );
  });
});

describe("exportRequest", () => {
  test("Markdown carries front matter; .tinydoc a fresh state and the id", async () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stateOf("Q4 plan", "Ship"));
    const meta = {
      title: "Q4 plan",
      tags: ["work"],
      createdAt: null,
      modifiedAt: null,
    };
    const md = await exportRequest("id-1", doc, "md", meta);
    expect(new TextDecoder().decode(md.data)).toContain("Ship");
    expect(new TextDecoder().decode(md.data)).toContain("work");
    expect("docId" in md).toBe(false);
    const tiny = await exportRequest("id-1", doc, "tinydoc", meta);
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

describe("exportRequest with images (P2.8+)", () => {
  const meta = { title: "Trip", tags: [], createdAt: null, modifiedAt: null };
  const HEX = "cd".repeat(32);

  test("HTML is a whole page that keeps asset refs for main", async () => {
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Trip" }],
        },
        { type: "image", attrs: { src: `asset:sha256-${HEX}`, alt: "map" } },
      ],
    });
    const request = await exportRequest("id-1", doc, "html", meta);
    expect(request).toMatchObject({ name: "Trip", format: "html" });
    const html = new TextDecoder().decode(request.data);
    expect(html).toContain("<title>Trip</title>");
    expect(html).toContain(`src="asset:sha256-${HEX}"`);
    expect("images" in request).toBe(false);
    doc.destroy();
  });

  test("Markdown sends inline images' bytes once, as asset refs", async () => {
    const png = buildPng([]);
    const hex = await sha256Hex(png);
    const url = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Trip" }],
        },
        { type: "image", attrs: { src: url, alt: "a" } },
        { type: "image", attrs: { src: url, alt: "b" } },
        { type: "image", attrs: { src: "data:image/svg+xml;base64,PHN2Zz4=" } },
      ],
    });
    const request = await exportRequest("id-1", doc, "md", meta);
    const md = new TextDecoder().decode(request.data);
    expect(md).toContain(`![a](asset:sha256-${hex})`);
    expect(md).toContain(`![b](asset:sha256-${hex})`);
    expect(md).not.toContain("data:image/png");
    expect(request.images?.map((image) => image.hex)).toEqual([hex]);
    expect(request.images?.[0].bytes).toEqual(png);
    doc.destroy();
  });

  test("too large: how large, how much over, and what still works", () => {
    expect(
      tooLargeMessage("Trip", {
        bytes: 86_402_253,
        limit: 64 * 1024 * 1024,
      }),
    ).toBe(
      "“Trip” is too large to copy with its images: 82.4 MB, 18.4 MB over the 64 MB limit. Export it as Markdown, or remove some images.",
    );
    expect(sharedMessage(0)).toBeNull();
    expect(sharedMessage(2)).toBe(
      "2 images couldn't be found and aren't in the copy.",
    );
  });

  test("the export pill names missing images", () => {
    expect(exportedMessage("Trip.md", 0)).toBe("Exported “Trip.md”.");
    expect(exportedMessage("Trip.md", 1)).toContain(
      "One image couldn't be found",
    );
    expect(exportedMessage("Trip.md", 3)).toContain(
      "3 images couldn't be found",
    );
  });

  test("Copy as Markdown puts the body on the clipboard, refs kept", async () => {
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Trip" }],
        },
        { type: "image", attrs: { src: `asset:sha256-${HEX}`, alt: "" } },
      ],
    });
    let copied = "";
    const clipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied = text;
        },
      },
    });
    try {
      await copyMarkdown(doc);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: clipboard,
      });
    }
    expect(copied).toBe(`# Trip\n\n![](asset:sha256-${HEX})\n`);
    doc.destroy();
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
          copyMarkdown: (id) => calls.push(`copy:${id}`),
          shareDocument: (id) => calls.push(`share:${id}`),
          openSnapshots: (id) => calls.push(`snap:${id}`),
          importFiles: (folder) => calls.push(`import:${folder}`),
          revealBackup: {
            label: "Show in Finder",
            run: (id) => calls.push(`reveal:${id}`),
          },
        },
      },
    );
    const ids = docEntries.map((entry) => entry?.id ?? "-");
    const reveal = docEntries.find((entry) => entry?.id === "reveal-backup");
    expect(reveal?.label).toBe("Show in Finder");
    reveal?.run();
    expect(calls.pop()).toBe("reveal:d1");
    expect(ids).toContain("export-md");
    expect(ids).toContain("export-html");
    expect(ids).toContain("export-tinydoc");
    expect(ids).toContain("snapshots");
    expect(ids.at(-1)).toBe("trash");
    const runs = [
      "export-md",
      "export-html",
      "copy-markdown",
      "share",
      "snapshots",
    ];
    for (const entry of docEntries)
      if (entry && runs.includes(entry.id)) entry.run();
    expect(calls).toEqual([
      "d1:md",
      "d1:html",
      "copy:d1",
      "share:d1",
      "snap:d1",
    ]);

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

  test("Copy Link to Document is offered for a keyed document by a host with links (LK2)", () => {
    const keyed = {
      ...snapshot,
      items: [
        { id: "d1", title: "Doc", createdAt: 0, linkKey: "ab".repeat(16) },
      ],
    } as unknown as LibraryIndexSnapshot;
    const copied: string[] = [];
    const entries = (snap: LibraryIndexSnapshot, withLinks: boolean) =>
      itemMenuEntries({ kind: "doc", id: "d1" }, snap, actions, {
        pinnedRow: false,
        mac: true,
        fileActions: withLinks
          ? { copyDocumentLink: (id) => copied.push(id) }
          : {},
      });
    const ids = (snap: LibraryIndexSnapshot, withLinks: boolean) =>
      entries(snap, withLinks).map((entry) => entry?.id ?? "-");
    expect(ids(keyed, true)).toContain("copy-link");
    // No key, or a host without document links (the web library today).
    expect(ids(snapshot, true)).not.toContain("copy-link");
    expect(ids(keyed, false)).not.toContain("copy-link");
    const entry = entries(keyed, true).find((each) => each?.id === "copy-link");
    expect(entry?.label).toBe("Copy Link to Document");
    entry?.run();
    expect(copied).toEqual(["d1"]);
  });
});
