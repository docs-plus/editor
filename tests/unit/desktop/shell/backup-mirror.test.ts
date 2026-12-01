/**
 * The readable backup folder (P2.9b follow-up; plan §3.2, architecture
 * D-A7): safe single-component names, a manifest that is never trusted,
 * one `.tinydoc` and `.md` per document rewritten only when it changed,
 * images written once beside them, renamed and deleted documents, and a
 * scheduler that reports a failing folder instead of throwing. The mirror
 * runs over a real library and a real temp folder; the Markdown thread
 * runs as a real `worker_thread`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import {
  BackupWorkerClient,
  BackupWorkerError,
} from "@/desktop/main/backup/backup-worker-client";
import { createBackups } from "@/desktop/main/backup/backups";
import type { BackupFs } from "@/desktop/main/backup/doc-files";
import { folderProblemOf } from "@/desktop/main/backup/doc-files";
import {
  MAX_MANIFEST_BYTES,
  parseManifest,
  serializeManifest,
} from "@/desktop/main/backup/manifest";
import {
  ASSETS_GC_INTERVAL_MS,
  HELD_RELEASE_MS,
  HELD_RELEASE_PASSES,
  MIRROR_SETTLE_MS,
  type MirrorDeps,
  type MirrorDoc,
  runMirror,
} from "@/desktop/main/backup/mirror";
import {
  assetFileName,
  assetHexOf,
  backupFolderProblem,
  childPath,
  DELETED_RETENTION_MS,
  isSafeName,
  MIRROR_MANIFEST,
  mirrorStem,
} from "@/desktop/main/backup/names";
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
  type TestClock,
} from "@/tests/helpers/storage-library";

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "0f8fad5b-aaaa-469f-a165-70867728950e";
const WORKER = join(
  import.meta.dir,
  "../../../../desktop/backup-thread/worker.ts",
);

function state(title: string, body = "Body text."): Uint8Array {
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

describe("names", () => {
  test("a safe name is one path component", () => {
    for (const name of ["Q4 plan-0f8fad5b.md", "a", "notes (2).tinydoc"])
      expect(isSafeName(name)).toBe(true);
    for (const name of [
      "",
      ".",
      "..",
      "../x.md",
      "a/b.md",
      "a\\b.md",
      ".hidden",
      "trailing.",
      "trailing ",
      "con.md",
      "LPT1",
      "nul .txt",
      "a\u0000b",
      "a:b",
      "x".repeat(256),
      42,
      null,
    ])
      expect(isSafeName(name)).toBe(false);
  });

  test("childPath stays directly inside the folder", () => {
    expect(childPath("/b", "x.md")).toBe("/b/x.md");
    expect(childPath("/b", MIRROR_MANIFEST)).toBe(`/b/${MIRROR_MANIFEST}`);
    expect(() => childPath("/b", "../x.md")).toThrow();
    expect(() => childPath("/b", "..")).toThrow();
    expect(() => childPath("/b", "a/x.md")).toThrow();
  });

  test("a mirror stem is the clean title and the short id", () => {
    expect(mirrorStem("Q4 plan", DOC)).toBe("Q4 plan-0f8fad5b");
    expect(mirrorStem("../../etc/passwd", DOC)).toBe("etc passwd-0f8fad5b");
    expect(mirrorStem("", DOC)).toBe("Untitled-0f8fad5b");
    expect(mirrorStem("CON", DOC)).toBe("CON_-0f8fad5b");
    expect(mirrorStem("a‮b", DOC)).toBe("a b-0f8fad5b");
    expect(mirrorStem("Q4", DOC, true)).toBe(
      "Q4-0f8fad5bd9cb469fa16570867728950e",
    );
    const long = mirrorStem("x".repeat(400), DOC);
    expect(long.length).toBeLessThanOrEqual(240 - "Deleted/".length);
    expect(isSafeName(`${long}.tinydoc`)).toBe(true);
    expect(() => mirrorStem("x", "../../x")).toThrow();
  });

  test("image file names", () => {
    const hex = "a".repeat(64);
    expect(assetFileName(hex, "image/jpeg")).toBe(`${hex}.jpg`);
    expect(assetFileName(hex, "image/svg+xml")).toBeNull();
    expect(assetFileName("../x", "image/png")).toBeNull();
    expect(assetHexOf(`${hex}.png`)).toBe(hex);
    expect(assetHexOf(`${hex}.png.tmp`)).toBeNull();
  });

  test("a backup folder is never a root, the library or around it", () => {
    const lib = "/Users/a/Library/Application Support/TinyDocy/library";
    expect(backupFolderProblem("/Users/a/TinyDocy Backups", lib)).toBeNull();
    expect(backupFolderProblem("relative/path", lib)).toBe("not_absolute");
    expect(backupFolderProblem("/", lib)).toBe("root");
    expect(backupFolderProblem(lib, lib)).toBe("library");
    expect(backupFolderProblem(`${lib}/daily`, lib)).toBe("library");
    expect(backupFolderProblem("/Users/a", lib)).toBe("library");
    expect(backupFolderProblem("/Users/a/Library/x/..", lib)).toBe("library");
  });
});

describe("manifest", () => {
  test("round-trips and drops anything unsafe", () => {
    const text = JSON.stringify({
      v: 1,
      at: 5,
      docs: {
        [DOC]: { stem: "Q4-0f8fad5b", modifiedAt: 3 },
        [OTHER]: { stem: "../escape", modifiedAt: 3 },
        "not-a-uuid": { stem: "x", modifiedAt: 1 },
        "0f8fad5b-bbbb-469f-a165-70867728950e": { stem: "y", modifiedAt: -1 },
      },
      deleted: { "Old-12345678": 9, "../../x": 9, ok: "soon" },
    });
    const manifest = parseManifest(text);
    expect([...manifest.docs.keys()]).toEqual([DOC]);
    expect([...manifest.deleted.keys()]).toEqual(["Old-12345678"]);
    expect(manifest.at).toBe(5);
    expect(parseManifest(serializeManifest(manifest))).toEqual(manifest);
  });

  test("unreadable, newer or huge manifests read as empty", () => {
    for (const text of [
      null,
      "{",
      "[]",
      JSON.stringify({ v: 2, docs: { [DOC]: { stem: "a", modifiedAt: 1 } } }),
      `{"v":1,"docs":{},"pad":"${"x".repeat(MAX_MANIFEST_BYTES)}"}`,
    ])
      expect(parseManifest(text).docs.size).toBe(0);
  });
});

describe("the Markdown thread", () => {
  test("renders a document with front matter", async () => {
    const client = new BackupWorkerClient(WORKER);
    try {
      const { markdown, hexes } = await client.render({
        state: state("Q4 plan", "Ship it."),
        tags: ["work"],
        createdAt: Date.UTC(2026, 10, 1),
        modifiedAt: Date.UTC(2026, 10, 2),
      });
      expect(hexes).toEqual([]);
      expect(markdown).toContain('title: "Q4 plan"');
      expect(markdown).toContain("work");
      expect(markdown).toContain("# Q4 plan");
      expect(markdown).toContain("Ship it.");
    } finally {
      client.stop();
    }
  });

  test("bytes that aren't Yjs are refused, and stop() rejects the wait", async () => {
    const client = new BackupWorkerClient(WORKER);
    try {
      const bad = client.render({
        state: new Uint8Array([1, 2, 3, 250]),
        tags: [],
        createdAt: 0,
        modifiedAt: 0,
      });
      await expect(bad).rejects.toBeInstanceOf(BackupWorkerError);
      const waiting = client.render({
        state: state("x"),
        tags: [],
        createdAt: 0,
        modifiedAt: 0,
      });
      client.stop();
      await expect(waiting).rejects.toMatchObject({ code: "stopped" });
      // A stopped client starts a fresh thread for the next request.
      expect(
        await client.render({
          state: state("again"),
          tags: [],
          createdAt: 0,
          modifiedAt: 0,
        }),
      ).toMatchObject({ markdown: expect.stringContaining("again") });
    } finally {
      client.stop();
    }
  });

  test("a document past the deadline is stopped", async () => {
    const client = new BackupWorkerClient(WORKER, { timeoutMs: 1 });
    try {
      await expect(
        client.render({
          state: state("slow", "x ".repeat(50_000)),
          tags: [],
          createdAt: 0,
          modifiedAt: 0,
        }),
      ).rejects.toMatchObject({ code: "timeout" });
    } finally {
      client.stop();
    }
  });
});

let temp: ReturnType<typeof createTempDir>;
let backupDir: string;
let library: Library;
let clock: TestClock;

beforeEach(() => {
  temp = createTempDir();
  backupDir = join(temp.dir, "TinyDocy Backups");
  mkdirSync(backupDir);
  clock = createClock();
  library = openTestLibrary(join(temp.dir, "lib"), createTestHost(clock));
});

afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

/** Storage calls over the real library, as main's client makes them. */
const call: StorageCall = (async (op: string, args: unknown) => {
  const result = dispatch(library, { id: 1, op, args } as StorageRequest);
  if (!result.ok) throw Object.assign(new Error("storage"), result.error);
  return result.value;
}) as StorageCall;

function docsOf(): MirrorDoc[] {
  return library.sidebar().docs.map((doc) => ({
    id: doc.id,
    title: doc.title,
    createdAt: doc.createdAt,
    modifiedAt: doc.modifiedAt,
    tags: [],
  }));
}

const renders: string[] = [];
function mirrorDeps(over: Partial<MirrorDeps> = {}): MirrorDeps {
  return {
    fs: nodeBackupFs,
    state: (docId) => call("stateOf", { docId }),
    identity: (docId) => call("docIdentity", { docId }),
    readAsset: (hex) => call("readAsset", { hex }),
    render: async ({ state: bytes }) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, bytes);
      const text = doc.getXmlFragment("default").toString();
      doc.destroy();
      renders.push(text);
      return { markdown: `# ${text}\n`, hexes: [] };
    },
    now: () => clock.now,
    stopped: () => false,
    libraryId: "lib-a",
    ...over,
  };
}

function importDoc(title: string, body?: string): string {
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
    state(title, body),
  ).id;
}

const files = (dir = backupDir) =>
  readdirSync(dir)
    .filter((name) => !name.startsWith("."))
    .sort();

describe("runMirror", () => {
  test("writes a .tinydoc and .md per document, then only what changed", async () => {
    const id = importDoc("Q4 plan");
    clock.advance(MIRROR_SETTLE_MS);
    renders.length = 0;
    const first = await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(first).toMatchObject({ ok: true, written: 1, pending: 0 });
    const stem = mirrorStem("Q4 plan", id);
    expect(files()).toEqual([`${stem}.md`, `${stem}.tinydoc`]);
    const decoded = decodeTinydoc(
      new Uint8Array(readFileSync(join(backupDir, `${stem}.tinydoc`))),
    );
    expect(decoded.ok && decoded.file.header.assets).toBe("external");
    expect(decoded.ok && decoded.file.header.lineage).toBe(
      library.docIdentity(id).lineage,
    );
    expect(readFileSync(join(backupDir, `${stem}.md`), "utf8")).toContain(
      "Q4 plan",
    );
    expect(existsSync(join(backupDir, MIRROR_MANIFEST))).toBe(true);

    // Nothing changed: nothing is rendered or written.
    const second = await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(second).toMatchObject({ ok: true, written: 0 });
    expect(renders).toHaveLength(1);
    // No temp file is left behind.
    expect(readdirSync(backupDir).filter((n) => n.endsWith(".tmp"))).toEqual(
      [],
    );
  });

  test("temp files a quit left mid-write are swept; other dotfiles stay", async () => {
    const stale = ".tdy-0f8fad5b-d9cb-469f-a165-70867728950e.tmp";
    writeFileSync(join(backupDir, stale), "half");
    writeFileSync(join(backupDir, ".DS_Store"), "finder");
    await runMirror(backupDir, [], mirrorDeps());
    expect(existsSync(join(backupDir, stale))).toBe(false);
    expect(existsSync(join(backupDir, ".DS_Store"))).toBe(true);
  });

  test("a document being edited waits for the next pass, unless forced", async () => {
    importDoc("Busy");
    const waited = await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(waited).toMatchObject({ ok: true, written: 0, pending: 1 });
    expect(files()).toEqual([]);
    const forced = await runMirror(backupDir, docsOf(), mirrorDeps(), {
      force: true,
    });
    expect(forced).toMatchObject({ ok: true, written: 1, pending: 0 });
  });

  test("a renamed document replaces its files; a deleted one moves to Deleted/", async () => {
    const id = importDoc("Before");
    const keep = importDoc("Keep");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const docs = docsOf().map((doc) =>
      doc.id === id
        ? { ...doc, title: "After", modifiedAt: doc.modifiedAt + 1 }
        : doc,
    );
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docs, mirrorDeps());
    const after = mirrorStem("After", id);
    const kept = mirrorStem("Keep", keep);
    expect(files()).toEqual(
      [
        `${after}.md`,
        `${after}.tinydoc`,
        `${kept}.md`,
        `${kept}.tinydoc`,
      ].sort(),
    );

    // Deleted forever: gone from the library's answer.
    const result = await runMirror(
      backupDir,
      docs.filter((doc) => doc.id !== id),
      mirrorDeps(),
    );
    expect(result).toMatchObject({ ok: true, moved: 1 });
    expect(files()).toEqual(["Deleted", `${kept}.md`, `${kept}.tinydoc`]);
    expect(files(join(backupDir, "Deleted"))).toEqual([
      `${after}.md`,
      `${after}.tinydoc`,
    ]);

    // 30 days later the copies go.
    clock.advance(DELETED_RETENTION_MS);
    await runMirror(
      backupDir,
      docs.filter((doc) => doc.id !== id),
      mirrorDeps(),
    );
    expect(files(join(backupDir, "Deleted"))).toEqual([]);
  });

  test("a new library (a reinstall) never moves another library's backups", async () => {
    const id = importDoc("Kept");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const before = files();
    expect(before).toHaveLength(2);
    // The reinstalled app: another library id, no documents yet.
    const result = await runMirror(
      backupDir,
      [],
      mirrorDeps({ libraryId: "lib-b" }),
    );
    expect(result).toMatchObject({ ok: true, moved: 0 });
    expect(files()).toEqual(before);
    const manifest = parseManifest(
      readFileSync(join(backupDir, MIRROR_MANIFEST), "utf8"),
    );
    expect(manifest.library).toBe("lib-b");
    // Stamped with the library that wrote it.
    expect([...manifest.others]).toEqual([[mirrorStem("Kept", id), "lib-a"]]);
    // Still kept 30 days later, on every pass.
    clock.advance(DELETED_RETENTION_MS);
    await runMirror(backupDir, [], mirrorDeps({ libraryId: "lib-b" }));
    expect(files()).toEqual(before);
  });

  test("the brake holds what went missing at once, then releases it (B1, round 3)", async () => {
    for (let i = 0; i < 15; i += 1) importDoc(`Doc ${i}`);
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const before = files();
    expect(before).toHaveLength(30);
    // 12 of 15 gone in one pass (a repair, a broken library): held.
    const kept = docsOf().slice(0, 3);
    expect(await runMirror(backupDir, kept, mirrorDeps())).toMatchObject({
      ok: true,
      moved: 0,
      heldBack: 12,
    });
    expect(files()).toEqual(before);
    // Back up now pressed many times at once releases nothing: it takes
    // a few stable passes *and* a day (#238 recheck).
    for (let pass = 0; pass < HELD_RELEASE_PASSES + 3; pass += 1)
      expect(
        await runMirror(backupDir, kept, mirrorDeps(), { force: true }),
      ).toMatchObject({ moved: 0, heldBack: 12 });
    clock.advance(HELD_RELEASE_MS - 1);
    expect(await runMirror(backupDir, kept, mirrorDeps())).toMatchObject({
      moved: 0,
      heldBack: 12,
    });
    clock.advance(1);
    expect(await runMirror(backupDir, kept, mirrorDeps())).toMatchObject({
      moved: 12,
      heldBack: 0,
    });
    expect(files().filter((name) => name !== "Deleted")).toHaveLength(6);
    // A few at a time move at once.
    expect(
      await runMirror(backupDir, kept.slice(1), mirrorDeps()),
    ).toMatchObject({ moved: 1, heldBack: 0 });
  });

  test("an empty library holds everything until Move to Deleted; a document that comes back is current again", async () => {
    for (let i = 0; i < 3; i += 1) importDoc(`Doc ${i}`);
    clock.advance(MIRROR_SETTLE_MS);
    const all = docsOf();
    await runMirror(backupDir, all, mirrorDeps());
    for (let pass = 0; pass < HELD_RELEASE_PASSES + 2; pass += 1)
      expect(await runMirror(backupDir, [], mirrorDeps())).toMatchObject({
        moved: 0,
        heldBack: 3,
      });
    // One comes back (a repair): it is current again, not held.
    expect(
      await runMirror(backupDir, all.slice(0, 1), mirrorDeps()),
    ).toMatchObject({ heldBack: 2 });
    // Settings' "Move to Deleted".
    expect(
      await runMirror(backupDir, all.slice(0, 1), mirrorDeps(), {
        releaseHeld: true,
      }),
    ).toMatchObject({ moved: 2, heldBack: 0 });
    expect(files(join(backupDir, "Deleted"))).toHaveLength(4);
  });

  test("one file the disk refuses is a per-file failure; a folder that refuses the manifest is a folder problem (round 3)", async () => {
    const locked = importDoc("Locked");
    importDoc("Fine");
    clock.advance(MIRROR_SETTLE_MS);
    const lockedStem = mirrorStem("Locked", locked);
    const refusing = (refuse: (path: string) => boolean): BackupFs => ({
      ...nodeBackupFs,
      writeAtomic: async (path, data) => {
        if (refuse(path))
          throw Object.assign(new Error("locked"), { code: "EPERM" });
        return nodeBackupFs.writeAtomic(path, data);
      },
    });
    const perFile = await runMirror(
      backupDir,
      docsOf(),
      mirrorDeps({ fs: refusing((path) => path.includes(lockedStem)) }),
    );
    expect(perFile).toMatchObject({ ok: true, written: 1, failed: 1 });
    // Tried again next pass, and written once the file is free.
    expect(await runMirror(backupDir, docsOf(), mirrorDeps())).toMatchObject({
      written: 1,
      failed: 0,
    });
    // The manifest itself refused: the folder can't be written.
    const touched = docsOf().map((doc) => ({
      ...doc,
      modifiedAt: doc.modifiedAt + 1,
    }));
    expect(
      await runMirror(
        backupDir,
        touched,
        mirrorDeps({ fs: refusing(() => true) }),
        { force: true },
      ),
    ).toEqual({ ok: false, problem: "permission" });
  });

  test("files a restore brought back are adopted: out of others, into Deleted/ (round 3)", async () => {
    const id = importDoc("Old");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const stem = mirrorStem("Old", id);
    // A reinstall: the old entry becomes another library's.
    await runMirror(backupDir, [], mirrorDeps({ libraryId: "lib-b" }));
    expect(files()).toEqual([`${stem}.md`, `${stem}.tinydoc`]);
    // The new library restored it: the old files go to Deleted/.
    expect(
      await runMirror(backupDir, [], mirrorDeps({ libraryId: "lib-b" }), {
        adopt: [stem, "not-ours"],
      }),
    ).toMatchObject({ ok: true });
    expect(files()).toEqual(["Deleted"]);
    expect(files(join(backupDir, "Deleted"))).toEqual([
      `${stem}.md`,
      `${stem}.tinydoc`,
    ]);
    const manifest = parseManifest(
      readFileSync(join(backupDir, MIRROR_MANIFEST), "utf8"),
    );
    expect(manifest.others.size).toBe(0);
    expect(manifest.deleted.has(stem)).toBe(true);
  });

  test("a .md moved to Deleted/ links to ../assets/", async () => {
    const hex = "e".repeat(64);
    const deps = mirrorDeps({
      render: async () => ({
        markdown: `![x](assets/${hex}.png) and asset:sha256-${hex}\n`,
        hexes: [hex],
      }),
      readAsset: async () => ({
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
      }),
    });
    const id = importDoc("Pic");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), deps);
    await runMirror(backupDir, [], deps, { releaseHeld: true });
    const md = readFileSync(
      join(backupDir, "Deleted", `${mirrorStem("Pic", id)}.md`),
      "utf8",
    );
    expect(md).toContain(`](../assets/${hex}.png)`);
    expect(md).not.toContain("](assets/");
  });

  test("a case-only rename keeps the files (B2)", async () => {
    const id = importDoc("Plan");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const docs = docsOf().map((doc) => ({
      ...doc,
      title: "PLAN",
      modifiedAt: doc.modifiedAt + 1,
    }));
    expect(
      await runMirror(backupDir, docs, mirrorDeps(), { force: true }),
    ).toMatchObject({ written: 1 });
    const stem = mirrorStem("PLAN", id);
    expect(files()).toEqual([`${stem}.md`, `${stem}.tinydoc`]);
    expect(readFileSync(join(backupDir, `${stem}.md`), "utf8")).toContain(
      "Plan",
    );
  });

  test("Deleted/ or assets/ as a link is refused, and nothing outside is touched (S4)", async () => {
    const outside = join(temp.dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "notes.md"), "keep");
    const id = importDoc("Gone");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    const stem = mirrorStem("Gone", id);
    symlinkSync(outside, join(backupDir, "Deleted"));
    // Name the outside file as if it were this document's copy in Deleted/.
    writeFileSync(join(outside, `${stem}.md`), "keep too");
    clock.advance(DELETED_RETENTION_MS);
    const result = await runMirror(backupDir, [], mirrorDeps());
    expect(result).toEqual({ ok: false, problem: "unsafe" });
    expect(readdirSync(outside).sort()).toEqual([`${stem}.md`, "notes.md"]);
    expect(files()).toEqual(["Deleted", `${stem}.md`, `${stem}.tinydoc`]);
  });

  test("a manifest stem must end in its own document's id (S5)", async () => {
    const id = importDoc("Doc");
    writeFileSync(join(backupDir, "notes.md"), "mine");
    writeFileSync(
      join(backupDir, MIRROR_MANIFEST),
      JSON.stringify({
        v: 1,
        library: "lib-a",
        docs: { [id]: { stem: "notes", modifiedAt: 0 } },
        others: ["notes"],
        deleted: { notes: 0 },
      }),
    );
    const manifest = parseManifest(
      readFileSync(join(backupDir, MIRROR_MANIFEST), "utf8"),
    );
    expect(manifest.docs.size).toBe(0);
    expect(manifest.others.size).toBe(0);
    expect(manifest.deleted.size).toBe(0);
    clock.advance(DELETED_RETENTION_MS);
    await runMirror(
      backupDir,
      docsOf().map((doc) => ({ ...doc, title: "Renamed" })),
      mirrorDeps(),
    );
    expect(readFileSync(join(backupDir, "notes.md"), "utf8")).toBe("mine");
  });

  test("long and CJK titles fit the 255-byte name limit, temp file included", async () => {
    const latin = importDoc("x".repeat(250));
    const cjk = importDoc("文".repeat(200));
    clock.advance(MIRROR_SETTLE_MS);
    const result = await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(result).toMatchObject({ ok: true, written: 2, failed: 0 });
    for (const id of [latin, cjk]) {
      const name = files().find((n) => n.includes(id.slice(0, 8)));
      expect(name).toBeTruthy();
      expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
    }
  });

  test("a hostile manifest can't reach outside the folder", async () => {
    const outside = join(temp.dir, "outside.md");
    writeFileSync(outside, "keep me");
    const id = importDoc("Doc");
    writeFileSync(
      join(backupDir, MIRROR_MANIFEST),
      JSON.stringify({
        v: 1,
        docs: {
          [id]: { stem: "../outside", modifiedAt: 0 },
          [OTHER]: { stem: "../outside", modifiedAt: 0 },
        },
        deleted: { "../outside": 0 },
      }),
    );
    clock.advance(DELETED_RETENTION_MS);
    const result = await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(result.ok).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe("keep me");
  });

  test("a link where a backup file goes is replaced, never written through", async () => {
    const id = importDoc("Linked");
    const target = join(temp.dir, "target.md");
    writeFileSync(target, "untouched");
    symlinkSync(target, join(backupDir, `${mirrorStem("Linked", id)}.md`));
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), mirrorDeps());
    expect(readFileSync(target, "utf8")).toBe("untouched");
  });

  test("two documents whose short stems clash get the long one", async () => {
    const docs: MirrorDoc[] = [
      { id: DOC, title: "Same", createdAt: 0, modifiedAt: 0, tags: [] },
      {
        id: "0f8fad5b-0000-4000-8000-000000000000",
        title: "Same",
        createdAt: 0,
        modifiedAt: 0,
        tags: [],
      },
    ];
    const bytes = state("Same");
    const result = await runMirror(
      backupDir,
      docs,
      mirrorDeps({
        state: async () => bytes,
        identity: async () => ({ lineage: DOC, schema: 0 }),
      }),
      { force: true },
    );
    expect(result).toMatchObject({ ok: true, written: 2 });
    expect(files()).toHaveLength(4);
  });

  test("a Markdown failure still writes the .tinydoc and is tried again next pass (B3)", async () => {
    importDoc("Odd");
    clock.advance(MIRROR_SETTLE_MS);
    let fail = true;
    const deps = mirrorDeps({
      render: async () =>
        fail
          ? { markdown: null, hexes: [] }
          : { markdown: "# fixed\n", hexes: [] },
    });
    const result = await runMirror(backupDir, docsOf(), deps);
    expect(result).toMatchObject({ ok: true, written: 1, markdownFailed: 1 });
    expect(files().map((name) => name.split(".").pop())).toEqual(["tinydoc"]);
    // Nothing changed in the library, yet the next pass makes the `.md`.
    fail = false;
    expect(await runMirror(backupDir, docsOf(), deps)).toMatchObject({
      written: 1,
      markdownFailed: 0,
    });
    expect(
      files()
        .map((name) => name.split(".").pop())
        .sort(),
    ).toEqual(["md", "tinydoc"]);
  });

  test("a render the thread fails on still writes the images the document linked (#298 final recheck)", async () => {
    const hex = "d".repeat(64);
    const png = new Uint8Array([137, 80, 78, 71]);
    let fail = false;
    const deps = mirrorDeps({
      render: async () => {
        if (fail) throw new BackupWorkerError("crashed");
        return { markdown: `![](asset:sha256-${hex})\n`, hexes: [hex] };
      },
      readAsset: async () => ({ bytes: png, mime: "image/png" }),
    });
    const id = importDoc("Pictures");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), deps);
    // The image goes missing from the folder, then the next render fails.
    rmSync(join(backupDir, "assets", `${hex}.png`));
    fail = true;
    const result = await runMirror(backupDir, docsOf(), deps, {
      force: true,
      rewrite: [id],
    });
    expect(result).toMatchObject({ ok: true, written: 1, markdownFailed: 1 });
    expect(readdirSync(join(backupDir, "assets"))).toEqual([`${hex}.png`]);
  });

  test("a pass stopped mid-document writes nothing for it (pending)", async () => {
    importDoc("Stopped");
    clock.advance(MIRROR_SETTLE_MS);
    let stopped = false;
    const result = await runMirror(
      backupDir,
      docsOf(),
      mirrorDeps({
        render: async () => {
          stopped = true;
          throw new BackupWorkerError("stopped");
        },
        stopped: () => stopped,
      }),
    );
    expect(result).toMatchObject({ ok: true, written: 0, pending: 1 });
    expect(files()).toEqual([]);
  });

  test("images are written once to assets/ and the Markdown links to them", async () => {
    const hex = "b".repeat(64);
    const png = new Uint8Array([137, 80, 78, 71]);
    let reads = 0;
    const deps = mirrorDeps({
      render: async () => ({
        markdown: `![x](asset:sha256-${hex})\n![y](asset:sha256-${"c".repeat(64)})\n`,
        hexes: [hex, "c".repeat(64)],
      }),
      readAsset: async (asked) => {
        reads += 1;
        return asked === hex ? { bytes: png, mime: "image/png" } : null;
      },
    });
    importDoc("One");
    importDoc("Two");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), deps);
    expect(readdirSync(join(backupDir, "assets"))).toEqual([`${hex}.png`]);
    const md = files().find((name) => name.endsWith(".md")) as string;
    const text = readFileSync(join(backupDir, md), "utf8");
    expect(text).toContain(`](assets/${hex}.png)`);
    // An image the library no longer has keeps its ref.
    expect(text).toContain(`asset:sha256-${"c".repeat(64)}`);
    // The second document found the image already there.
    expect(reads).toBe(3);
  });

  test("weekly cleanup removes only images this library wrote that nothing links to", async () => {
    const [a, b, c] = ["a", "b", "c"].map((ch) => ch.repeat(64));
    const png = new Uint8Array([137, 80, 78, 71]);
    let images: Record<string, string[]> = {};
    const deps = mirrorDeps({
      render: async ({ state: bytes }) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, bytes);
        const title = doc.getXmlFragment("default").toString();
        doc.destroy();
        const hexes = images[title.includes("Keep") ? "keep" : "change"] ?? [];
        return {
          markdown: hexes.map((hex) => `![](asset:sha256-${hex})`).join("\n"),
          hexes,
        };
      },
      readAsset: async () => ({ bytes: png, mime: "image/png" }),
    });
    // An image file no manifest wrote (an older build, or by hand).
    mkdirSync(join(backupDir, "assets"));
    writeFileSync(join(backupDir, "assets", `${c}.png`), png);
    images = { keep: [a], change: [b] };
    importDoc("Keep");
    const changing = importDoc("Change");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), deps);
    const assetFiles = () => readdirSync(join(backupDir, "assets")).sort();
    expect(assetFiles()).toEqual([`${a}.png`, `${b}.png`, `${c}.png`]);
    // "Change" drops its image; the next cleanup (a week on) removes it.
    images = { keep: [a], change: [] };
    const touched = docsOf().map((doc) =>
      doc.id === changing ? { ...doc, modifiedAt: doc.modifiedAt + 1 } : doc,
    );
    clock.advance(MIRROR_SETTLE_MS);
    expect(await runMirror(backupDir, touched, deps)).toMatchObject({
      assetsRemoved: 0,
    });
    expect(assetFiles()).toHaveLength(3);
    clock.advance(ASSETS_GC_INTERVAL_MS);
    expect(await runMirror(backupDir, touched, deps)).toMatchObject({
      assetsRemoved: 1,
    });
    expect(assetFiles()).toEqual([`${a}.png`, `${c}.png`]);
    // "Keep" is deleted: its copy in Deleted/ keeps its image until the
    // copy itself goes.
    const onlyChange = touched.filter((doc) => doc.id === changing);
    expect(await runMirror(backupDir, onlyChange, deps)).toMatchObject({
      moved: 1,
    });
    clock.advance(ASSETS_GC_INTERVAL_MS);
    await runMirror(backupDir, onlyChange, deps);
    expect(assetFiles()).toEqual([`${a}.png`, `${c}.png`]);
    clock.advance(DELETED_RETENTION_MS);
    expect(await runMirror(backupDir, onlyChange, deps)).toMatchObject({
      assetsRemoved: 1,
    });
    // The file no manifest wrote stays.
    expect(assetFiles()).toEqual([`${c}.png`]);
  });

  test("a document that comes back keeps its Deleted/ copy's images linked (#298 recheck)", async () => {
    const [x, y] = ["d", "e"].map((ch) => ch.repeat(64));
    let image = x;
    const doc: MirrorDoc = {
      id: DOC,
      title: "Back",
      createdAt: 0,
      modifiedAt: 1,
      tags: [],
    };
    const deps = mirrorDeps({
      state: async () => state("Back"),
      identity: async () => ({ lineage: DOC, schema: 0 }),
      render: async () => ({
        markdown: `![](asset:sha256-${image})`,
        hexes: [image],
      }),
      readAsset: async () => ({
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
      }),
    });
    const assetFiles = () => readdirSync(join(backupDir, "assets")).sort();
    await runMirror(backupDir, [doc], deps, { force: true });
    // Deleted forever: its copy (linking X) moves to Deleted/.
    await runMirror(backupDir, [], deps, { releaseHeld: true });
    // The same document comes back (a snapshot restore), now with Y, and
    // its current copy has the same stem as the one in Deleted/.
    image = y;
    await runMirror(backupDir, [{ ...doc, modifiedAt: 2 }], deps, {
      force: true,
    });
    clock.advance(ASSETS_GC_INTERVAL_MS);
    await runMirror(backupDir, [{ ...doc, modifiedAt: 2 }], deps);
    expect(assetFiles()).toEqual([`${x}.png`, `${y}.png`]);
    // The Deleted/ copy is purged: X goes, Y (the current copy's) stays.
    clock.advance(DELETED_RETENTION_MS);
    await runMirror(backupDir, [{ ...doc, modifiedAt: 2 }], deps);
    expect(assetFiles()).toEqual([`${y}.png`]);
  });

  test("the manifest's size cap counts bytes, so CJK titles never make it unreadable (#298 final recheck)", () => {
    const manifest = parseManifest(null);
    manifest.library = "lib-a";
    const hex = (n: number) => n.toString(16).padStart(64, "0");
    // 20,000 documents with CJK titles and an image each: about 6.8 M
    // characters but about 10 MB, over the 8 MiB a read accepts.
    for (let i = 0; i < 20_000; i += 1) {
      const id = `0f8fad5b-d9cb-469f-a165-${i.toString(16).padStart(12, "0")}`;
      manifest.docs.set(id, {
        stem: `${"文".repeat(78)}${i}-${id.slice(0, 8)}`,
        modifiedAt: i,
      });
      manifest.docRefs.set(id, [hex(i)]);
      manifest.assets.set(hex(i), `${hex(i)}.png`);
    }
    const json = serializeManifest(manifest);
    expect(new TextEncoder().encode(json).byteLength).toBeLessThanOrEqual(
      MAX_MANIFEST_BYTES,
    );
    const read = parseManifest(json);
    expect(read.docs.size).toBe(20_000);
    expect(read.imageTracking).toBe(false);
  });

  test("a manifest is compact, and drops image tracking rather than outgrow the read cap (#298 recheck)", () => {
    const manifest = parseManifest(null);
    manifest.library = "lib-a";
    const hex = (n: number) => n.toString(16).padStart(64, "0");
    // 2,000 documents with 20 images each fit comfortably.
    for (let i = 0; i < 2_000; i += 1) {
      const id = `0f8fad5b-d9cb-469f-a165-${i.toString(16).padStart(12, "0")}`;
      manifest.docs.set(id, {
        stem: `Doc ${i}-${id.slice(0, 8)}`,
        modifiedAt: i,
      });
      const refs = Array.from({ length: 20 }, (_, k) => hex(i * 20 + k));
      manifest.docRefs.set(id, refs);
      for (const ref of refs) manifest.assets.set(ref, `${ref}.png`);
    }
    const json = serializeManifest(manifest);
    expect(json.length).toBeLessThan(MAX_MANIFEST_BYTES);
    expect(json).not.toContain("\n ");
    const back = parseManifest(json);
    expect(back.docs.size).toBe(2_000);
    expect(back.docRefs.size).toBe(2_000);
    // Far more images than fit: tracking goes, the documents stay.
    for (let i = 0; i < 60_000; i += 1)
      manifest.assets.set(hex(1_000_000 + i), `${hex(1_000_000 + i)}.png`);
    const big = serializeManifest(manifest);
    expect(big.length).toBeLessThan(MAX_MANIFEST_BYTES);
    const read = parseManifest(big);
    expect(read.docs.size).toBe(2_000);
    expect(read.imageTracking).toBe(false);
    expect(read.assets.size).toBe(0);
  });

  test("a new library never removes the images the old one wrote", async () => {
    const a = "a".repeat(64);
    const deps = mirrorDeps({
      render: async () => ({ markdown: `![](asset:sha256-${a})`, hexes: [a] }),
      readAsset: async () => ({
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
      }),
    });
    importDoc("Old");
    clock.advance(MIRROR_SETTLE_MS);
    await runMirror(backupDir, docsOf(), deps);
    clock.advance(ASSETS_GC_INTERVAL_MS);
    await runMirror(backupDir, [], { ...deps, libraryId: "lib-b" });
    clock.advance(ASSETS_GC_INTERVAL_MS + DELETED_RETENTION_MS);
    await runMirror(backupDir, [], { ...deps, libraryId: "lib-b" });
    expect(readdirSync(join(backupDir, "assets"))).toEqual([`${a}.png`]);
  });

  test("a missing or read-only folder is a problem, not a throw", async () => {
    importDoc("Doc");
    clock.advance(MIRROR_SETTLE_MS);
    expect(
      await runMirror(join(temp.dir, "nope"), docsOf(), mirrorDeps()),
    ).toEqual({ ok: false, problem: "missing" });
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(backupDir, 0o500);
      try {
        expect(await runMirror(backupDir, docsOf(), mirrorDeps())).toEqual({
          ok: false,
          problem: "permission",
        });
      } finally {
        chmodSync(backupDir, 0o700);
      }
    }
    expect(folderProblemOf({ code: "ENOSPC" })).toBe("disk_full");
    expect(folderProblemOf(new Error("x"))).toBeNull();
  });
});

describe("createBackups", () => {
  const timers: Array<() => void> = [];
  let ready: string | null = null;
  beforeEach(() => {
    ready = null;
  });
  const backupsFor = (
    folder: string,
    isDefault = false,
    fs: BackupFs = nodeBackupFs,
  ) =>
    createBackups({
      call,
      fs,
      render: async () => ({ markdown: "# md\n", hexes: [] }),
      stopRender: () => undefined,
      folder: () => folder,
      isDefaultFolder: () => isDefault,
      libraryId: () => "lib-a",
      readyFolder: () => ready,
      markReady: (folder) => {
        ready = folder;
      },
      now: () => clock.now,
      log: () => undefined,
      setTimer: (_ms, run) => {
        timers.push(run);
        return () => undefined;
      },
    });

  test("Back up now mirrors at once and the status says when", async () => {
    importDoc("Doc");
    const backups = backupsFor(backupDir);
    expect((await backups.status()).lastBackup).toBeNull();
    const result = await backups.runNow();
    expect(result).toMatchObject({ ok: true, written: 1 });
    const status = await backups.status();
    expect(status).toMatchObject({
      folder: backupDir,
      lastBackup: clock.now,
      running: false,
      problem: null,
    });
    // A fresh launch reads the time from the folder's manifest.
    expect((await backupsFor(backupDir).status()).lastBackup).toBe(clock.now);
  });

  test("the default folder is created; a chosen one never is", async () => {
    importDoc("Doc");
    const chosen = join(temp.dir, "Unplugged");
    const missing = backupsFor(chosen);
    expect(await missing.runNow()).toEqual({ ok: false, problem: "missing" });
    expect((await missing.status()).problem).toBe("missing");
    expect(existsSync(chosen)).toBe(false);
    const fresh = join(temp.dir, "Default Backups");
    expect(await backupsFor(fresh, true).runNow()).toMatchObject({ ok: true });
    expect(existsSync(fresh)).toBe(true);
  });

  test("a chosen folder that lost its manifest (an empty mount point) is missing (S6)", async () => {
    importDoc("Doc");
    const backups = backupsFor(backupDir);
    expect(await backups.runNow()).toMatchObject({ ok: true });
    expect(ready).toBe(backupDir);
    // The drive is unplugged: the mount point is an empty folder.
    for (const name of readdirSync(backupDir))
      rmSync(join(backupDir, name), { recursive: true, force: true });
    expect(await backups.runNow()).toEqual({ ok: false, problem: "missing" });
    expect(readdirSync(backupDir)).toEqual([]);
  });

  test("adopt takes only files from this folder; releaseHeld moves held files", async () => {
    const id = importDoc("Doc");
    const backups = backupsFor(backupDir);
    await backups.runNow();
    const stem = mirrorStem("Doc", id);
    library.trashDoc(id);
    library.purgeDoc(id);
    // An empty library: held, until Move to Deleted.
    expect(await backups.runNow()).toMatchObject({ heldBack: 1 });
    expect((await backups.status()).heldBack).toBe(1);
    expect(await backups.releaseHeld()).toMatchObject({ moved: 1 });
    expect((await backups.status()).heldBack).toBe(0);
    // A file elsewhere is never adopted.
    backups.adopt([join(temp.dir, `${stem}.tinydoc`)]);
    expect(files(join(backupDir, "Deleted"))).toEqual([
      `${stem}.md`,
      `${stem}.tinydoc`,
    ]);
  });

  test("main hears when backups start and stop failing (app health)", async () => {
    importDoc("Doc");
    const chosen = join(temp.dir, "Later");
    const changes: Array<string | null> = [];
    const backups = createBackups({
      call,
      fs: nodeBackupFs,
      render: async () => ({ markdown: "# md\n", hexes: [] }),
      stopRender: () => undefined,
      folder: () => chosen,
      isDefaultFolder: () => false,
      libraryId: () => "lib-a",
      readyFolder: () => null,
      markReady: () => undefined,
      onProblemChange: (problem) => changes.push(problem),
      now: () => clock.now,
      log: () => undefined,
      setTimer: () => () => undefined,
    });
    await backups.runNow();
    await backups.runNow();
    mkdirSync(chosen);
    await backups.runNow();
    expect(changes).toEqual(["missing", null]);
  });

  test("Show in Finder: one document is mirrored on demand, then found (UX §5.6)", async () => {
    const id = importDoc("Fresh");
    importDoc("Other");
    const backups = backupsFor(backupDir);
    // No mirror yet: only this document is written, nothing else moves.
    const first = await backups.mirrorDoc(id);
    const stem = mirrorStem("Fresh", id);
    expect(first).toEqual({
      path: join(backupDir, `${stem}.md`),
      title: "Fresh",
      gone: false,
      problem: null,
    });
    expect(files()).toEqual([`${stem}.md`, `${stem}.tinydoc`]);
    // "Last backup" didn't move for a one-document pass.
    expect((await backups.status()).lastBackup).toBeNull();
    // Already there: found without a pass.
    expect((await backups.mirrorDoc(id)).path).toBe(first.path);
    expect(
      await backups.mirrorDoc("0f8fad5b-d9cb-469f-a165-000000000000"),
    ).toMatchObject({ gone: true, path: null });
  });

  test("Show in Finder with a failing folder: no file, and the problem is reported", async () => {
    const id = importDoc("Doc");
    const backups = backupsFor(join(temp.dir, "Unplugged"));
    expect(await backups.mirrorDoc(id)).toEqual({
      path: null,
      title: "Doc",
      gone: false,
      problem: "missing",
    });
    expect((await backups.status()).problem).toBe("missing");
  });

  test("Show in Finder rewrites files deleted by hand; one file failing is not a folder problem (#297 review)", async () => {
    const id = importDoc("Gone by hand");
    const stem = mirrorStem("Gone by hand", id);
    const backups = backupsFor(backupDir);
    await backups.runNow();
    rmSync(join(backupDir, `${stem}.md`));
    rmSync(join(backupDir, `${stem}.tinydoc`));
    // The manifest still lists them: they are written again.
    expect(await backups.mirrorDoc(id)).toMatchObject({
      path: join(backupDir, `${stem}.md`),
      problem: null,
    });
    // Its write fails but the folder is fine: no path, and no problem.
    rmSync(join(backupDir, `${stem}.md`));
    rmSync(join(backupDir, `${stem}.tinydoc`));
    const refusing = backupsFor(backupDir, false, {
      ...nodeBackupFs,
      writeAtomic: async (path, data) => {
        if (path.includes(stem))
          throw Object.assign(new Error("locked"), { code: "EPERM" });
        return nodeBackupFs.writeAtomic(path, data);
      },
    });
    expect(await refusing.mirrorDoc(id)).toMatchObject({
      path: null,
      problem: null,
    });
    expect((await refusing.status()).problem).toBeNull();
  });

  test("Show in Finder waits for a running pass, never beside it", async () => {
    importDoc("A");
    const id = importDoc("B");
    let release: () => void = () => undefined;
    let held = true;
    const backups = createBackups({
      call,
      fs: nodeBackupFs,
      render: async () => {
        if (held)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return { markdown: "# md\n", hexes: [] };
      },
      stopRender: () => undefined,
      folder: () => backupDir,
      isDefaultFolder: () => false,
      libraryId: () => "lib-a",
      readyFolder: () => null,
      markReady: () => undefined,
      now: () => clock.now,
      log: () => undefined,
      setTimer: () => () => undefined,
    });
    const pass = backups.runNow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let revealed = false;
    const shown = backups.mirrorDoc(id).then((found) => {
      revealed = true;
      return found;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(revealed).toBe(false);
    held = false;
    release();
    await pass;
    expect((await shown).path).toBe(
      join(backupDir, `${mirrorStem("B", id)}.md`),
    );
  });

  test("while a restore reads the folder, no pass moves or releases files (#245 recheck)", async () => {
    const ids = ["A", "B", "C"].map((title) => importDoc(title));
    const backups = backupsFor(backupDir);
    await backups.runNow();
    for (const id of ids) {
      library.trashDoc(id);
      library.purgeDoc(id);
    }
    expect(await backups.runNow()).toMatchObject({ heldBack: 3 });
    const before = files();
    await backups.withMovesPaused(async () => {
      // Move to Deleted, or any pass, while restoring: nothing moves.
      expect(await backups.releaseHeld()).toMatchObject({ moved: 0 });
      expect(await backups.runNow()).toMatchObject({ moved: 0 });
      expect(files()).toEqual(before);
    });
    // The request still stands: the next pass does it.
    expect(await backups.runNow()).toMatchObject({ moved: 3, heldBack: 0 });
  });

  test("foreignBackups finds another library's current files, before and after this one claims the folder", async () => {
    const id = importDoc("Old");
    const old = backupsFor(backupDir);
    await old.runNow();
    const stem = mirrorStem("Old", id);
    const ours = createBackups({
      call,
      fs: nodeBackupFs,
      render: async () => ({ markdown: "# md\n", hexes: [] }),
      stopRender: () => undefined,
      folder: () => backupDir,
      isDefaultFolder: () => false,
      libraryId: () => "lib-b",
      readyFolder: () => null,
      markReady: () => undefined,
      now: () => clock.now,
      log: () => undefined,
      setTimer: () => () => undefined,
    });
    const before = await ours.foreignBackups();
    expect(before).toEqual({
      libraries: ["lib-a"],
      at: clock.now,
      files: [join(backupDir, `${stem}.tinydoc`)],
    });
    // The same library sees nothing foreign.
    expect(await old.foreignBackups()).toBeNull();
    // After the new library's first pass the files are its "others",
    // still known as lib-a's (#319 review: a relaunch after the claim).
    library.trashDoc(id);
    library.purgeDoc(id);
    await ours.runNow();
    const after = await ours.foreignBackups();
    expect(after?.libraries).toEqual(["lib-a"]);
    expect(after?.files).toEqual(before?.files);
    // Declined (Start Empty): not offered again, after the claim too.
    expect(await ours.foreignBackups(["lib-a"])).toBeNull();
    // The other library, back in a shared folder, never counts its own
    // former files as foreign.
    expect(await old.foreignBackups()).toBeNull();
    // Adopted: nothing foreign is left.
    ours.adopt(before?.files ?? []);
    await ours.runNow();
    expect(await ours.foreignBackups()).toBeNull();
  });

  test("a pass already running when a restore starts moves nothing during it (#245 final recheck)", async () => {
    importDoc("Keep");
    const gone = importDoc("Gone");
    let gate: (() => void) | null = null;
    let entered: () => void = () => undefined;
    const inRender = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let block = false;
    const backups = createBackups({
      call,
      fs: nodeBackupFs,
      render: async () => {
        if (block) {
          entered();
          await new Promise<void>((resolve) => {
            gate = resolve;
          });
        }
        return { markdown: "# md\n", hexes: [] };
      },
      stopRender: () => undefined,
      folder: () => backupDir,
      isDefaultFolder: () => false,
      libraryId: () => "lib-a",
      readyFolder: () => null,
      markReady: () => undefined,
      now: () => clock.now,
      log: () => undefined,
      setTimer: () => () => undefined,
    });
    await backups.runNow();
    const goneStem = mirrorStem("Gone", gone);
    // A new document makes the next pass render; Gone is deleted forever.
    importDoc("Fresh");
    library.trashDoc(gone);
    library.purgeDoc(gone);
    block = true;
    const running = backups.runNow();
    await inRender;
    let movedDuringRestore = true;
    await backups.withMovesPaused(async () => {
      (gate as (() => void) | null)?.();
      await running;
      movedDuringRestore = !readdirSync(backupDir).includes(
        `${goneStem}.tinydoc`,
      );
    });
    expect(movedDuringRestore).toBe(false);
    // After the restore, the next pass moves it.
    block = false;
    expect(await backups.runNow()).toMatchObject({ moved: 1 });
  });

  test("a document deleted during a restore moves only after it (#245 recheck)", async () => {
    const keep = importDoc("Keep");
    const gone = importDoc("Gone");
    const backups = backupsFor(backupDir);
    await backups.runNow();
    library.trashDoc(gone);
    library.purgeDoc(gone);
    await backups.withMovesPaused(async () => {
      // Normally one document gone moves at once; not while restoring.
      expect(await backups.runNow()).toMatchObject({ moved: 0 });
      expect(files()).toHaveLength(4);
    });
    expect(await backups.runNow()).toMatchObject({ moved: 1 });
    expect(
      files().filter((name) => name.includes(keep.slice(0, 8))),
    ).toHaveLength(2);
  });

  test("passes asked for while one runs coalesce into one more", async () => {
    importDoc("Doc");
    let lists = 0;
    const counting = ((op: string, args: unknown) => {
      if (op === "sidebar") lists += 1;
      return call(op as never, args as never);
    }) as StorageCall;
    const backups = createBackups({
      call: counting,
      fs: nodeBackupFs,
      render: async () => ({ markdown: "# md\n", hexes: [] }),
      stopRender: () => undefined,
      folder: () => backupDir,
      isDefaultFolder: () => false,
      libraryId: () => "lib-a",
      readyFolder: () => ready,
      markReady: (folder) => {
        ready = folder;
      },
      now: () => clock.now,
      log: () => undefined,
      setTimer: () => () => undefined,
    });
    await Promise.all([backups.runNow(), backups.runNow(), backups.runNow()]);
    expect(lists).toBe(2);
  });

  test("start schedules passes; stop ends them", async () => {
    timers.length = 0;
    const backups = backupsFor(backupDir);
    backups.start();
    expect(timers).toHaveLength(1);
    backups.stop();
  });
});
