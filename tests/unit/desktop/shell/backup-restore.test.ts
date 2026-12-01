/**
 * Restore from backup… (P2.9b follow-up; UX §5.1, §5.5 "Two meanings of
 * restore"): files the mirror wrote come back into a library that lacks
 * them (title, lineage, content and images), a document the library still
 * has is left as it is, and anything else (a link, a damaged or foreign
 * file, a newer format) is reported by its base name and never written.
 * Real libraries, a real backup folder and the real backup thread.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { restoreLine } from "@/components/settings/panes/storage-pane";
import { BackupWorkerClient } from "@/desktop/main/backup/backup-worker-client";
import { MIRROR_SETTLE_MS, runMirror } from "@/desktop/main/backup/mirror";
import { nodeBackupFs } from "@/desktop/main/backup/node-backup-fs";
import {
  type RestoreDeps,
  restoreFromBackup,
  titleFromName,
} from "@/desktop/main/backup/restore";
import type { StorageCall } from "@/desktop/main/doc-handlers";
import { nodeFileOpsFs } from "@/desktop/main/node-file-ops-fs";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { encodeTinydoc } from "@/lib/tinydoc/format";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const WORKER = join(
  import.meta.dir,
  "../../../../desktop/backup-thread/worker.ts",
);

function docState(title: string, body: string, image?: string): Uint8Array {
  const doc = jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: title ? [{ type: "text", text: title }] : [],
      },
      { type: "paragraph", content: [{ type: "text", text: body }] },
      ...(image ? [{ type: "image", attrs: { src: image } }] : []),
    ],
  });
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

const callOf = (library: Library): StorageCall =>
  (async (op: string, args: unknown) => {
    const result = dispatch(library, { id: 1, op, args } as StorageRequest);
    if (!result.ok) throw Object.assign(new Error("storage"), result.error);
    return result.value;
  }) as StorageCall;

let temp: ReturnType<typeof createTempDir>;
let clock: TestClock;
let source: Library;
let target: Library;
let folder: string;
let worker: BackupWorkerClient;

beforeEach(() => {
  temp = createTempDir();
  clock = createClock();
  source = openTestLibrary(join(temp.dir, "a"), createTestHost(clock));
  target = openTestLibrary(join(temp.dir, "b"), createTestHost(clock));
  folder = join(temp.dir, "TinyDocy Backups");
  mkdirSync(folder);
  worker = new BackupWorkerClient(WORKER);
});

afterEach(() => {
  worker.stop();
  source.shutdown();
  target.shutdown();
  temp.cleanUp();
});

function importInto(library: Library, title: string, state: Uint8Array) {
  return library.importDoc(
    {
      title,
      folderId: null,
      schema: 0,
      lineage: null,
      tags: [],
      createdAt: null,
      modifiedAt: null,
      sourceName: null,
    },
    state,
  );
}

/** Mirrors `source` into the folder, as the app's pass does. */
async function mirror() {
  const call = callOf(source);
  clock.advance(MIRROR_SETTLE_MS);
  const result = await runMirror(
    folder,
    source.sidebar().docs.map((doc) => ({
      id: doc.id,
      title: doc.title,
      createdAt: doc.createdAt,
      modifiedAt: doc.modifiedAt,
      tags: [],
    })),
    {
      fs: nodeBackupFs,
      state: (docId) => call("stateOf", { docId }),
      identity: (docId) => call("docIdentity", { docId }),
      readAsset: (hex) => call("readAsset", { hex }),
      render: (input) => worker.render(input),
      now: () => clock.now,
      stopped: () => false,
      libraryId: "lib-a",
    },
  );
  expect(result.ok).toBe(true);
}

const logs: unknown[] = [];
const deps = (library: Library): RestoreDeps => ({
  fs: nodeFileOpsFs,
  inspect: (name, bytes) => worker.inspect(name, bytes),
  call: callOf(library),
  now: () => clock.now,
  log: (...entry) => logs.push(entry),
});

const tinydocs = () =>
  readdirSync(folder)
    .filter((name) => name.endsWith(".tinydoc"))
    .map((name) => join(folder, name));

const textOf = (library: Library, id: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, library.stateOf(id));
  const text = doc.getXmlFragment("default").toString();
  doc.destroy();
  return text;
};

describe("restoreFromBackup", () => {
  test("brings missing documents back with their title, lineage and images", async () => {
    const png = contractImage(1);
    const hex = await sha256Hex(png);
    const plan = importInto(
      source,
      "Q4 plan",
      docState("Q4 plan", "Ship it.", formatAssetRef(hex)),
    );
    source.claim(plan.id, "w1");
    source.putAsset("w1", {
      docId: plan.id,
      bytes: png,
      mime: "image/png",
      hex,
      origin: "insert",
    });
    source.close(plan.id, "w1");
    importInto(source, "Notes", docState("Notes", "Remember."));
    await mirror();
    expect(readdirSync(join(folder, "assets"))).toEqual([`${hex}.png`]);

    const report = await restoreFromBackup(tinydocs(), deps(target));
    expect(report).toMatchObject({
      restored: 2,
      existing: 0,
      inTrash: 0,
      failed: [],
    });
    const docs = target.sidebar().docs;
    expect(docs.map((doc) => doc.title).sort()).toEqual(["Notes", "Q4 plan"]);
    const restored = docs.find((doc) => doc.title === "Q4 plan");
    expect(restored && target.docIdentity(restored.id).lineage).toBe(
      source.docIdentity(plan.id).lineage,
    );
    expect(textOf(target, restored?.id as string)).toContain("Ship it.");
    // The image came from assets/, checked by its hash.
    expect(target.hasAssets([hex])).toEqual([hex]);
    expect(target.readAsset(hex)?.bytes).toEqual(png);
  });

  test("a document the library has is left as it is; restoring twice adds nothing", async () => {
    importInto(source, "Kept", docState("Kept", "Original."));
    await mirror();
    // Restoring into the same library: its lineage is here.
    expect(await restoreFromBackup(tinydocs(), deps(source))).toMatchObject({
      restored: 0,
      existing: 1,
      inTrash: 0,
      failed: [],
    });
    expect(source.sidebar().docs).toHaveLength(1);
    await restoreFromBackup(tinydocs(), deps(target));
    expect(await restoreFromBackup(tinydocs(), deps(target))).toMatchObject({
      restored: 0,
      existing: 1,
    });
    expect(target.sidebar().docs).toHaveLength(1);
  });

  test("a file already here is adopted only when the library has the same content (#319 final recheck)", async () => {
    const { id } = importInto(source, "Kept", docState("Kept", "Original."));
    await mirror();
    await restoreFromBackup(tinydocs(), deps(target));
    // The same content: the file is a copy of the library's document, and
    // of the source's own (whose Yjs history differs from the file's).
    expect(
      (await restoreFromBackup(tinydocs(), deps(target))).presentPaths,
    ).toEqual(tinydocs());
    expect(
      (await restoreFromBackup(tinydocs(), deps(source))).presentPaths,
    ).toEqual(tinydocs());
    // Edited on the other computer, mirrored again: the file is newer than
    // this library's copy, so it is counted but never adopted.
    source.load(id, "w");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, source.stateOf(id));
    const before = Y.encodeStateVector(doc);
    const added = new Y.XmlElement("paragraph");
    added.insert(0, [new Y.XmlText("Later.")]);
    doc.getXmlFragment("default").push([added]);
    source.append(id, "w", {
      origin: "local",
      update: Y.encodeStateAsUpdate(doc, before),
    });
    doc.destroy();
    source.close(id, "w");
    await mirror();
    const newer = await restoreFromBackup(tinydocs(), deps(target));
    expect(newer).toMatchObject({ restored: 0, existing: 1 });
    expect(newer.presentPaths).toEqual([]);
  });

  test("links, foreign, damaged and newer files are reported by name, never written", async () => {
    importInto(source, "Real", docState("Real", "Body."));
    await mirror();
    const real = tinydocs()[0];
    const link = join(folder, "link.tinydoc");
    symlinkSync(real, link);
    const foreign = join(folder, "notes.md");
    writeFileSync(foreign, "# notes");
    const damaged = join(folder, "damaged.tinydoc");
    writeFileSync(damaged, readFileSync(real).subarray(0, 20));
    const newer = join(folder, "newer.tinydoc");
    const bytes = encodeTinydoc({
      state: docState("x", "y"),
      lineage: null,
      schema: 0,
    });
    // minReader 3: made with a newer TinyDocy.
    const text = new TextDecoder()
      .decode(bytes)
      .replace('"minReader":2', '"minReader":3');
    writeFileSync(newer, text);
    const notYjs = join(folder, "not-yjs.tinydoc");
    writeFileSync(
      notYjs,
      encodeTinydoc({
        state: new Uint8Array([9, 9, 9]),
        lineage: null,
        schema: 0,
      }),
    );
    const missing = join(folder, "gone.tinydoc");

    const report = await restoreFromBackup(
      [link, foreign, damaged, newer, notYjs, missing],
      deps(target),
    );
    expect(report.restored).toBe(0);
    expect(report.failed).toEqual([
      { name: "link.tinydoc", reason: "unreadable" },
      { name: "notes.md", reason: "unsupported" },
      { name: "damaged.tinydoc", reason: "damaged" },
      { name: "newer.tinydoc", reason: "too_new" },
      { name: "not-yjs.tinydoc", reason: "damaged" },
      { name: "gone.tinydoc", reason: "unreadable" },
    ]);
    expect(target.sidebar().docs).toHaveLength(0);
  });

  test("a restore runs the import pipeline: links filtered, no history, newer schema refused (B1)", async () => {
    // A document with a javascript: link and text typed then deleted.
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Linked" }],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "click",
              marks: [
                { type: "hyperlink", attrs: { href: "javascript:alert(1)" } },
              ],
            },
          ],
        },
      ],
    });
    const fragment = doc.getXmlFragment("default");
    const secret = new Y.XmlText("SECRET-DELETED-TEXT");
    fragment.insert(fragment.length, [secret]);
    fragment.delete(fragment.length - 1, 1);
    const file = join(folder, "Linked-12345678.tinydoc");
    writeFileSync(
      file,
      encodeTinydoc({
        state: Y.encodeStateAsUpdate(doc),
        lineage: null,
        schema: 0,
      }),
    );
    doc.destroy();
    const newer = join(folder, "Newer-12345678.tinydoc");
    writeFileSync(
      newer,
      encodeTinydoc({
        state: docState("Newer", "x"),
        lineage: null,
        schema: 999,
      }),
    );
    const report = await restoreFromBackup([file, newer], deps(target));
    expect(report).toMatchObject({
      restored: 1,
      failed: [{ name: "Newer-12345678.tinydoc", reason: "too_new" }],
    });
    const restored = target.sidebar().docs[0];
    // Migrated on restore to this build's schema (chips, LK2: schema 1).
    expect(target.docIdentity(restored.id).schema).toBe(DOC_SCHEMA);
    const stored = target.stateOf(restored.id);
    expect(new TextDecoder().decode(stored)).not.toContain(
      "SECRET-DELETED-TEXT",
    );
    expect(textOf(target, restored.id)).toContain("click");
    expect(textOf(target, restored.id)).not.toContain("javascript:");
  });

  test("more than 100 files are all restored (S2)", async () => {
    const paths: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const path = join(folder, `Doc ${i}-12345678.tinydoc`);
      writeFileSync(
        path,
        encodeTinydoc({
          state: docState(`Doc ${i}`, "x"),
          lineage: null,
          schema: 0,
        }),
      );
      paths.push(path);
    }
    expect(await restoreFromBackup(paths, deps(target))).toMatchObject({
      restored: 105,
      failed: [],
    });
  }, 60_000);

  test("a document waiting in the Trash is left there, however often you restore (S3)", async () => {
    importInto(source, "Trashed", docState("Trashed", "x"));
    await mirror();
    await restoreFromBackup(tinydocs(), deps(target));
    const id = target.sidebar().docs[0].id;
    target.trashDoc(id);
    for (let i = 0; i < 2; i += 1)
      expect(await restoreFromBackup(tinydocs(), deps(target))).toMatchObject({
        restored: 0,
        inTrash: 1,
      });
    expect(target.sidebar().docs).toHaveLength(0);
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 0,
        existing: 0,
        inTrash: 1,
        failed: [],
      }),
    ).toBe("1 is in the Trash. Restore it from there.");
  });

  test("an image that can't be restored is a broken image, not a failed file (S4)", async () => {
    const hex = "d".repeat(64);
    const file = join(folder, "Pic-12345678.tinydoc");
    writeFileSync(
      file,
      encodeTinydoc({
        state: docState("Pic", "x", formatAssetRef(hex)),
        lineage: null,
        schema: 0,
      }),
    );
    mkdirSync(join(folder, "assets"));
    // Not the image its name says: the hash check refuses it.
    writeFileSync(join(folder, "assets", `${hex}.png`), contractImage(2));
    expect(await restoreFromBackup([file], deps(target))).toMatchObject({
      restored: 1,
      existing: 0,
      inTrash: 0,
      failed: [],
    });
    expect(target.hasAssets([hex])).toEqual([]);
  });

  test("a file referencing more images than the store allows is refused (S5)", async () => {
    const images = Array.from({ length: 10_001 }, (_, i) => ({
      type: "image",
      attrs: { src: formatAssetRef(i.toString(16).padStart(64, "0")) },
    }));
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Many" }],
        },
        ...images,
      ],
    });
    const file = join(folder, "Many-12345678.tinydoc");
    writeFileSync(
      file,
      encodeTinydoc({
        state: Y.encodeStateAsUpdate(doc),
        lineage: null,
        schema: 0,
      }),
    );
    doc.destroy();
    expect(await restoreFromBackup([file], deps(target))).toMatchObject({
      restored: 0,
      failed: [{ name: "Many-12345678.tinydoc", reason: "too_large" }],
    });
  }, 60_000);

  test("a file in Deleted/ finds its images in the folder's assets/; missing ones are listed (round 3)", async () => {
    const png = contractImage(3);
    const hex = await sha256Hex(png);
    const lost = "f".repeat(64);
    mkdirSync(join(folder, "Deleted"));
    mkdirSync(join(folder, "assets"));
    writeFileSync(join(folder, "assets", `${hex}.png`), png);
    const file = join(folder, "Deleted", "Gone-12345678.tinydoc");
    const doc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Gone" }],
        },
        { type: "image", attrs: { src: formatAssetRef(hex) } },
        { type: "image", attrs: { src: formatAssetRef(lost) } },
      ],
    });
    writeFileSync(
      file,
      encodeTinydoc({
        state: Y.encodeStateAsUpdate(doc),
        lineage: null,
        schema: 0,
      }),
    );
    doc.destroy();
    const report = await restoreFromBackup([file], deps(target));
    expect(report).toMatchObject({
      restored: 1,
      failed: [],
      imagesMissing: [{ name: "Gone-12345678.tinydoc", count: 1 }],
      restoredPaths: [file],
    });
    expect(target.hasAssets([hex])).toEqual([hex]);
    expect(
      restoreLine({
        restored: 1,
        existing: 0,
        inTrash: 0,
        failed: [],
        imagesMissing: report.imagesMissing,
      }),
    ).toBe(
      "Restored 1 document from your backup. Some images couldn't be restored: Gone-12345678.tinydoc (1).",
    );
  });

  test("a document with no title takes the file's, without the short id", async () => {
    expect(titleFromName("Q4 plan-0f8fad5b.tinydoc")).toBe("Q4 plan");
    expect(titleFromName("Q4-0f8fad5bd9cb469fa16570867728950e.tinydoc")).toBe(
      "Q4",
    );
    expect(titleFromName("plain.tinydoc")).toBe("plain");
    const file = join(folder, "Lost title-12345678.tinydoc");
    writeFileSync(
      file,
      encodeTinydoc({
        state: docState("", "Body only."),
        lineage: null,
        schema: 0,
      }),
    );
    expect(await restoreFromBackup([file], deps(target))).toMatchObject({
      restored: 1,
    });
    expect(target.sidebar().docs[0]?.title).toBe("Lost title");
  });
});

describe("restoreLine (UX §5.1 copy)", () => {
  test("says what happened, in the backup's words", () => {
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 3,
        existing: 0,
        inTrash: 0,
        failed: [],
      }),
    ).toBe("Restored 3 documents from your backup.");
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 1,
        existing: 2,
        inTrash: 0,
        failed: [],
      }),
    ).toBe(
      "Restored 1 document from your backup. 2 were already in your library and were left as they are.",
    );
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 0,
        existing: 1,
        inTrash: 0,
        failed: [],
      }),
    ).toBe(
      "This document is already in your library, so nothing was restored.",
    );
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 2,
        existing: 0,
        inTrash: 0,
        failed: [{ name: "old.tinydoc", reason: "too_new" }],
      }),
    ).toBe(
      "2 of 3 documents were restored. 1 backup file couldn't be restored: old.tinydoc (made with a newer TinyDocy).",
    );
    expect(
      restoreLine({
        imagesMissing: [],
        restored: 0,
        existing: 0,
        inTrash: 0,
        failed: [
          { name: "a.tinydoc", reason: "damaged" },
          { name: "b.md", reason: "unsupported" },
        ],
      }),
    ).toBe(
      "Nothing was restored. 2 backup files couldn't be restored: a.tinydoc (damaged), b.md (not a TinyDocy backup).",
    );
    // Never the per-document restore's words (UX §5.5).
    for (const line of [
      restoreLine({
        imagesMissing: [],
        restored: 1,
        existing: 0,
        inTrash: 0,
        failed: [],
      }),
      restoreLine({
        imagesMissing: [],
        restored: 0,
        existing: 3,
        inTrash: 0,
        failed: [],
      }),
    ])
      expect(line).not.toMatch(/version|snapshot/i);
  });
});
