/**
 * Golden libraries (test strategy §1.9, Q11): one small desktop library
 * per `format_version`, committed under `tests/fixtures/libraries/`, that
 * every pull request opens with the current engine
 * (`tests/unit/desktop/storage/golden-libraries.test.ts`).
 *
 *   bun scripts/fixtures/make-golden-library.ts --format <n> [--out <dir>] [--force]
 *
 * A golden is what a release at format `n` holds for a fresh library: the
 * engine has always created a library at format 1 and run the format steps
 * up to its own, so this writes format 1 directly (the raw schema P2.6
 * shipped) and runs the real steps up to `n` only. Each golden holds:
 *
 * - 20 documents (title, body; one trashed, one pinned), three folders
 *   (one nested), tags (two that differ only by case, which format 2
 *   merges), one comment thread, and 3 images: inline `data:` images at
 *   format 1 (before the image store), `asset:` refs with their files
 *   from format 2;
 * - `doc.tinydoc`, one document exported as the `TINYDOC2` file;
 * - `manifest.json`: the summary as written, and as the engine of the
 *   commit that made it upgrades it. The test compares today's upgrade
 *   with `upgraded`.
 *
 * A new `format_version` (T25's format 4) needs its golden in the same
 * pull request: the test fails for any format from 1 to `FORMAT_VERSION`
 * without one, and says to run this with `--format <n>`.
 */

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Y from "yjs";

import { LIBRARY_FILE, type Library } from "@/desktop/storage/engine/library";
import { FORMAT_STEPS } from "@/desktop/storage/engine/migrations";
import { FORMAT_VERSION, SCHEMA_V1 } from "@/desktop/storage/engine/schema";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { listThreads } from "@/lib/comments/list-threads";
import {
  anchorKey,
  COMMENTS_ROOT,
  messageKey,
  THREAD_VERSION,
  threadKey,
} from "@/lib/comments/model";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { encodeTinydoc } from "@/lib/tinydoc/format";
import { buildPng, pngChunk } from "@/tests/helpers/image-bytes";
import {
  createClock,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

export const GOLDEN_ROOT = "tests/fixtures/libraries";
export const GOLDEN_DOCS = 20;
const OWNER = "golden-maker";
/** Every timestamp in a golden: fixed, so two makes of one format agree. */
const T0 = Date.UTC(2026, 0, 1);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const hex32 = (n: number) => n.toString(16).padStart(32, "0");
export const goldenDocId = (d: number) => uuid(1000 + d);

const FOLDERS = [
  { id: uuid(10), parent: null, name: "Projects" },
  { id: uuid(11), parent: uuid(10), name: "Q4" },
  { id: uuid(12), parent: null, name: "Notes" },
];
const TAGS = [
  { id: uuid(50), name: "Café", color: "red" },
  { id: uuid(51), name: "cafe", color: null },
  { id: uuid(52), name: "Work", color: null },
];
const DOC_TAGS: [number, string][] = [
  [0, uuid(50)],
  [0, uuid(51)],
  [3, uuid(50)],
  [4, uuid(51)],
  [5, uuid(51)],
  [6, uuid(52)],
];
/** Documents holding an image, and the one with a comment thread. */
const IMAGE_DOCS = [7, 8, 9];
const COMMENT_DOC = 10;
const TRASHED_DOC = 1;
const PINNED_DOC = 2;

/** Three small, distinct, valid PNGs (a gAMA chunk varies their bytes). */
export function goldenImages(): { bytes: Uint8Array; hex: string }[] {
  return [45455, 55000, 100000].map((gamma) => {
    const value = new Uint8Array(4);
    new DataView(value.buffer).setUint32(0, gamma);
    const bytes = buildPng([pngChunk("gAMA", value)]);
    return { bytes, hex: createHash("sha256").update(bytes).digest("hex") };
  });
}

const dataUrl = (bytes: Uint8Array) =>
  `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;

/** A document the editor would write: a title heading, then the body. */
function documentState(d: number, format: number): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 100 + d;
  const fragment = doc.getXmlFragment("default");
  const title = new Y.XmlElement("heading");
  title.setAttribute("level", 1 as unknown as string);
  title.insert(0, [new Y.XmlText(`Golden ${d}`)]);
  const body = new Y.XmlElement("paragraph");
  const text = new Y.XmlText(
    `Body of golden document ${d}. It survives every format step unchanged.`,
  );
  body.insert(0, [text]);
  fragment.push([title, body]);
  const imageIndex = IMAGE_DOCS.indexOf(d);
  if (imageIndex >= 0) {
    const image = goldenImages()[imageIndex];
    const node = new Y.XmlElement("image");
    node.setAttribute(
      "src",
      format >= 2 ? formatAssetRef(image.hex) : dataUrl(image.bytes),
    );
    node.setAttribute("alt", `Golden image ${imageIndex + 1}`);
    fragment.push([node]);
  }
  if (d === COMMENT_DOC) {
    // One thread on "Body", with its opening message.
    const comments = doc.getMap(COMMENTS_ROOT);
    const tid = "T".repeat(22);
    const author = { id: "A".repeat(22), n: "Ada", k: "#64B5F6" as never };
    comments.set(threadKey(tid), {
      v: THREAD_VERSION,
      q: "Body",
      c: T0,
      au: author,
    });
    comments.set(anchorKey(tid), {
      s: Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(text, 0),
      ),
      e: Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(text, 4),
      ),
    });
    comments.set(messageKey(tid, tid), {
      au: author,
      b: "Is this the final wording?",
      c: T0,
    });
  }
  return Y.encodeStateAsUpdate(doc);
}

/** Writes `<dir>/library.sqlite` at format 1, as P2.6 shipped it. */
function writeFormat1(dir: string, format: number): void {
  const db = new Database(join(dir, LIBRARY_FILE), { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA_V1);
  const meta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  for (const [key, value] of [
    ["format_version", "1"],
    ["yjs_encoding", "v1"],
    ["library_id", uuid(1)],
    ["created_at", String(T0)],
    ["rev", "0"],
    ["unclean_exit", "0"],
  ])
    meta.run(key, value);
  db.exec("BEGIN");
  for (const folder of FOLDERS)
    db.prepare(
      "INSERT INTO folders (id, parent_id, name, created_at, modified_at) VALUES (?, ?, ?, ?, ?)",
    ).run(folder.id, folder.parent, folder.name, T0, T0);
  const insertDoc = db.prepare(
    `INSERT INTO docs (id, title, folder_id, created_at, modified_at, lineage,
       link_key, pinned, pin_key, trashed_at, trashed_from, size_bytes, schema)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let d = 0; d < GOLDEN_DOCS; d += 1) {
    const state = documentState(d, format);
    const folder = d % 3 === 0 ? FOLDERS[d % 2 === 0 ? 0 : 1].id : null;
    insertDoc.run(
      goldenDocId(d),
      `Golden ${d}`,
      folder,
      T0 + d,
      T0 + d,
      uuid(2000 + d),
      hex32(3000 + d),
      d === PINNED_DOC ? 1 : 0,
      d === PINNED_DOC ? "a0" : null,
      d === TRASHED_DOC ? T0 + 100 : null,
      d === TRASHED_DOC ? folder : null,
      state.byteLength,
      DOC_SCHEMA,
    );
    db.prepare(
      "INSERT INTO updates (doc_id, data, origin, created_at) VALUES (?, ?, 'local', ?)",
    ).run(goldenDocId(d), state, T0 + d);
  }
  for (const tag of TAGS)
    db.prepare("INSERT INTO tags (id, name, color) VALUES (?, ?, ?)").run(
      tag.id,
      tag.name,
      tag.color,
    );
  for (const [d, tagId] of DOC_TAGS)
    db.prepare("INSERT INTO doc_tags (doc_id, tag_id) VALUES (?, ?)").run(
      goldenDocId(d),
      tagId,
    );
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

export type GoldenDoc = {
  id: string;
  title: string;
  /** Folder names from the top, `/`-joined; "" at the library's top. */
  folder: string;
  tags: string[];
  trashed: boolean;
  pinned: boolean;
  /** sha256 of the editor fragment's JSON. */
  contentSha256: string;
  threads: number;
  /** Image `src` kinds in document order: `asset` or `data`. */
  images: ("asset" | "data")[];
};

export type GoldenSummary = {
  formatVersion: number;
  docs: GoldenDoc[];
  tags: string[];
  /** Stored image files (format 2 and up). */
  assets: string[];
};

function folderPath(db: Database, id: string | null): string {
  const names: string[] = [];
  let at = id;
  for (let depth = 0; at && depth < 10; depth += 1) {
    const row = db
      .query("SELECT name, parent_id FROM folders WHERE id = ?")
      .get(at) as { name: string; parent_id: string | null } | null;
    if (!row) break;
    names.unshift(row.name);
    at = row.parent_id;
  }
  return names.join("/");
}

/** The library's content, read through the engine (state) and its tables. */
export function summarizeLibrary(library: Library, dir: string): GoldenSummary {
  const db = new Database(join(dir, LIBRARY_FILE), { readonly: true });
  try {
    const docs = (
      db
        .query(
          "SELECT id, title, folder_id, pinned, trashed_at FROM docs ORDER BY id",
        )
        .all() as {
        id: string;
        title: string;
        folder_id: string | null;
        pinned: number;
        trashed_at: number | null;
      }[]
    ).map((row): GoldenDoc => {
      library.claim(row.id, OWNER);
      const loaded = library.load(row.id, OWNER);
      library.close(row.id, OWNER);
      const doc = new Y.Doc();
      if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
      for (const update of loaded.updates) Y.applyUpdate(doc, update);
      const fragment = doc.getXmlFragment("default");
      const images: ("asset" | "data")[] = [];
      for (const node of fragment.createTreeWalker(
        (n) => (n as Y.XmlElement).nodeName === "image",
      )) {
        const src = String((node as Y.XmlElement).getAttribute("src"));
        images.push(src.startsWith("asset:") ? "asset" : "data");
      }
      const summary: GoldenDoc = {
        id: row.id,
        title: row.title,
        folder: folderPath(db, row.folder_id),
        tags: (
          db
            .query(
              "SELECT t.name AS name FROM doc_tags dt JOIN tags t ON t.id = dt.tag_id WHERE dt.doc_id = ? ORDER BY t.name",
            )
            .all(row.id) as { name: string }[]
        ).map((tag) => tag.name),
        trashed: row.trashed_at !== null,
        pinned: row.pinned === 1,
        contentSha256: createHash("sha256")
          .update(JSON.stringify(fragment.toJSON()))
          .digest("hex"),
        threads: listThreads(doc).threads.length,
        images,
      };
      doc.destroy();
      return summary;
    });
    const tags = (
      db.query("SELECT name FROM tags ORDER BY name").all() as {
        name: string;
      }[]
    ).map((tag) => tag.name);
    const assets = existsSync(join(dir, "assets"))
      ? library.hasAssets(goldenImages().map((image) => image.hex))
      : [];
    return { formatVersion: library.status.formatVersion, docs, tags, assets };
  } finally {
    db.close();
  }
}

export type GoldenManifest = {
  format: number;
  /** The release that shipped this format (`v0.3.0`), or `unreleased`. */
  release: string;
  /** Which engine wrote the library (that release's own, or this tool's). */
  madeWith: string;
  /** What the golden holds, read at format `format`. */
  written: GoldenSummary;
  /** The same library opened (and upgraded) by the current engine. */
  upgraded: GoldenSummary;
  /** `doc.tinydoc`: which document, and its content hash. */
  tinydoc: { docId: string; contentSha256: string };
};

/** Opens a golden copy with this commit's engine (upgrading it). */
export function openUpgraded(libraryDir: string): {
  library: Library;
  dir: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "golden-open-"));
  cpSync(libraryDir, dir, { recursive: true });
  const library = openTestLibrary(
    dir,
    createTestHost(createClock(T0 + 10_000)),
  );
  return { library, dir };
}

/** Writes `manifest.json` for the golden in `dir` with this engine. */
export function writeGoldenManifest(
  dir: string,
  format: number,
  release: string,
  madeWith: string,
): GoldenManifest {
  const libraryDir = join(dir, "library");
  const summarize = (open: () => { library: Library; dir: string }) => {
    const opened = open();
    try {
      return summarizeLibrary(opened.library, opened.dir);
    } finally {
      opened.library.shutdown();
      rmSync(opened.dir, { recursive: true, force: true });
    }
  };
  // As written: opened at its own format, so nothing is upgraded.
  const written = summarize(() => {
    const copy = mkdtempSync(join(tmpdir(), "golden-written-"));
    cpSync(libraryDir, copy, { recursive: true });
    const library = openTestLibrary(copy, createTestHost(createClock(T0)), {
      formatVersion: format,
      formatSteps: FORMAT_STEPS.filter((step) => step.to <= format),
    });
    return { library, dir: copy };
  });
  const upgraded = summarize(() => openUpgraded(libraryDir));
  const manifest: GoldenManifest = {
    format,
    release,
    madeWith,
    written,
    upgraded,
    tinydoc: {
      docId: goldenDocId(COMMENT_DOC),
      contentSha256:
        written.docs.find((doc) => doc.id === goldenDocId(COMMENT_DOC))
          ?.contentSha256 ?? "",
    },
  };
  writeFileSync(
    join(dir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

export function makeGoldenLibrary(
  format: number,
  outRoot: string,
  options: { release?: string; madeWith?: string; force?: boolean } = {},
): { dir: string; manifest: GoldenManifest } {
  if (!Number.isInteger(format) || format < 1 || format > FORMAT_VERSION)
    throw new Error(`--format must be 1..${FORMAT_VERSION}`);
  const release = options.release ?? "unreleased";
  const out = join(outRoot, `${format}-${release}`);
  if (existsSync(out) && readdirSync(out).length > 0) {
    if (!options.force) throw new Error(`${out} exists; --force replaces it`);
    rmSync(out, { recursive: true, force: true });
  }
  const libraryDir = join(out, "library");
  mkdirSync(libraryDir, { recursive: true });
  writeFormat1(libraryDir, format);

  // The release at `format`: its steps only, then its own writes.
  const library = openTestLibrary(libraryDir, createTestHost(createClock(T0)), {
    formatVersion: format,
    formatSteps: FORMAT_STEPS.filter((step) => step.to <= format),
  });
  let tinydoc: Uint8Array;
  try {
    if (library.status.formatVersion !== format)
      throw new Error(`reached format ${library.status.formatVersion}`);
    if (format >= 2) {
      const images = goldenImages();
      IMAGE_DOCS.forEach((d, i) => {
        library.claim(goldenDocId(d), OWNER);
        library.putAsset(OWNER, {
          docId: goldenDocId(d),
          bytes: images[i].bytes,
          mime: "image/png",
          hex: images[i].hex,
          origin: "insert",
        });
        library.recountAssets(goldenDocId(d), OWNER, [images[i].hex]);
        library.close(goldenDocId(d), OWNER);
      });
    }
    library.claim(goldenDocId(COMMENT_DOC), OWNER);
    const loaded = library.load(goldenDocId(COMMENT_DOC), OWNER);
    library.close(goldenDocId(COMMENT_DOC), OWNER);
    const doc = new Y.Doc();
    if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
    for (const update of loaded.updates) Y.applyUpdate(doc, update);
    tinydoc = encodeTinydoc({
      state: Y.encodeStateAsUpdate(doc),
      lineage: uuid(2000 + COMMENT_DOC),
      schema: DOC_SCHEMA,
      savedAt: T0,
    });
    doc.destroy();
  } finally {
    library.shutdown();
  }
  // Committed in rollback-journal mode, so it opens read-only anywhere;
  // the engine turns its working copy back to WAL when it opens it.
  const compact = join(libraryDir, "golden.sqlite.partial");
  const raw = new Database(join(libraryDir, LIBRARY_FILE), { readonly: true });
  raw.prepare("VACUUM INTO ?").run(compact);
  raw.close();
  for (const name of readdirSync(libraryDir))
    if (name.startsWith(LIBRARY_FILE)) rmSync(join(libraryDir, name));
  renameSync(compact, join(libraryDir, LIBRARY_FILE));
  // The lock and the pre-migration backup the steps took are not part of
  // a golden.
  for (const name of readdirSync(libraryDir))
    if (/-(wal|shm)$|\.lock$|^library\.pre-v/.test(name))
      rmSync(join(libraryDir, name));
  writeFileSync(join(out, "doc.tinydoc"), tinydoc);
  const manifest = writeGoldenManifest(
    out,
    format,
    release,
    options.madeWith ?? "make-golden-library.ts with this commit's engine",
  );
  return { dir: out, manifest };
}

function main(argv: string[]): void {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const format = Number(arg("--format"));
  const release = arg("--release") ?? "unreleased";
  const madeWith = arg("--made-with");
  const only = arg("--manifest-only");
  if (only) {
    // A golden made by an older release's own engine: only the manifest
    // is written here, by this commit's engine.
    const manifest = writeGoldenManifest(
      only,
      format,
      release,
      madeWith ?? `the ${release} engine`,
    );
    console.log(`${only}: manifest for format ${manifest.format}`);
    return;
  }
  const out = arg("--out") ?? GOLDEN_ROOT;
  const { dir, manifest } = makeGoldenLibrary(format, out, {
    release,
    madeWith,
    force: argv.includes("--force"),
  });
  console.log(
    `${dir}: format ${manifest.format}, ${manifest.written.docs.length} documents, ${manifest.written.assets.length} images`,
  );
}

if (import.meta.main) main(process.argv.slice(2));
