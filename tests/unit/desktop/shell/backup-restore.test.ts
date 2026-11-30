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
    },
  );
  expect(result.ok).toBe(true);
}

const logs: unknown[] = [];
const deps = (library: Library): RestoreDeps => ({
  fs: nodeFileOpsFs,
  inspect: (bytes) => worker.inspect(bytes),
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
    expect(report).toEqual({ restored: 2, existing: 0, failed: [] });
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
    expect(await restoreFromBackup(tinydocs(), deps(source))).toEqual({
      restored: 0,
      existing: 1,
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
    expect(restoreLine({ restored: 3, existing: 0, failed: [] })).toBe(
      "Restored 3 documents from your backup.",
    );
    expect(restoreLine({ restored: 1, existing: 2, failed: [] })).toBe(
      "Restored 1 document from your backup. 2 were already in your library and were left as they are.",
    );
    expect(restoreLine({ restored: 0, existing: 1, failed: [] })).toBe(
      "This document is already in your library, so nothing was restored.",
    );
    expect(
      restoreLine({
        restored: 2,
        existing: 0,
        failed: [{ name: "old.tinydoc", reason: "too_new" }],
      }),
    ).toBe(
      "2 of 3 documents were restored. 1 backup file couldn't be restored: old.tinydoc (made with a newer TinyDocy).",
    );
    expect(
      restoreLine({
        restored: 0,
        existing: 0,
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
      restoreLine({ restored: 1, existing: 0, failed: [] }),
      restoreLine({ restored: 0, existing: 3, failed: [] }),
    ])
      expect(line).not.toMatch(/version|snapshot/i);
  });
});
