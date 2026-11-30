/**
 * The readable backup folder (P2.9b; plan §3.2, architecture D-A7 and
 * §5.4 `mirror.ts`): one current `.tinydoc` and `.md` per document, named
 * `<clean title>-<short id>`, rewritten when the document changed since
 * the last pass. A document deleted forever has its files moved to
 * `Deleted/`, where they stay 30 days. Electron-free: the file system,
 * storage and the Markdown renderer are injected.
 *
 * Safety:
 * - Every name is one checked path component under the folder main chose
 *   (`names.ts`); the manifest is re-validated on every read.
 * - Each file is written to a temp file and renamed, so a reader (or a
 *   crash) never sees half a file.
 * - A pass that can't list the library writes nothing and moves nothing:
 *   files only go to `Deleted/` for a document that is gone from a
 *   library that answered.
 */

import { join } from "node:path";

import { nameKey } from "@/lib/filenames";

import {
  type AssetIndex,
  type BackupFs,
  type FolderProblem,
  folderProblemOf,
  readAssetIndex,
  writeDocFiles,
} from "./doc-files";
import {
  emptyManifest,
  type MirrorManifest,
  parseManifest,
  serializeManifest,
} from "./manifest";
import {
  BACKUP_ASSETS_DIR,
  childPath,
  DELETED_DIR,
  DELETED_RETENTION_MS,
  docFileNames,
  MIRROR_MANIFEST,
  mirrorStem,
} from "./names";

/** A document the library holds (live or in the Trash). */
export type MirrorDoc = {
  id: string;
  title: string;
  createdAt: number;
  modifiedAt: number;
  tags: readonly string[];
};

/** A document changed this recently is still being edited: next pass. */
export const MIRROR_SETTLE_MS = 30_000;
/** The manifest is saved after this many documents, and at the end. */
const SAVE_EVERY = 25;

export type MirrorDeps = {
  fs: BackupFs;
  /** The document's merged state (storage `stateOf`). */
  state(docId: string): Promise<Uint8Array>;
  identity(docId: string): Promise<{ lineage: string; schema: number }>;
  /** Markdown with front matter, off main's thread; rejects when it can't. */
  render(input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }): Promise<string>;
  readAsset(hex: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
  now(): number;
  /** True once the pass should stop (quit, folder changed). */
  stopped(): boolean;
};

export type MirrorResult =
  | {
      ok: true;
      /** Documents whose files were written this pass. */
      written: number;
      /** Documents whose Markdown couldn't be made (the `.tinydoc` was). */
      markdownFailed: number;
      /** Documents moved to `Deleted/`. */
      moved: number;
      /** Documents left for the next pass (being edited, or stopped). */
      pending: number;
      /** When the folder was last brought up to date, if ever. */
      lastBackup: number | null;
    }
  | { ok: false; problem: FolderProblem | "unavailable" };

export async function readManifest(
  fs: BackupFs,
  folder: string,
): Promise<MirrorManifest> {
  try {
    return parseManifest(
      await fs.readText(childPath(folder, MIRROR_MANIFEST), 8 * 1024 * 1024),
    );
  } catch {
    return emptyManifest();
  }
}

async function saveManifest(
  fs: BackupFs,
  folder: string,
  manifest: MirrorManifest,
): Promise<void> {
  await fs.writeAtomic(
    childPath(folder, MIRROR_MANIFEST),
    serializeManifest(manifest),
  );
}

/** Moves a stem's files into `Deleted/` (whichever exist). */
async function moveToDeleted(fs: BackupFs, folder: string, stem: string) {
  const deleted = childPath(folder, DELETED_DIR);
  await fs.mkdir(deleted);
  for (const name of Object.values(docFileNames(stem))) {
    try {
      await fs.rename(childPath(folder, name), childPath(deleted, name));
    } catch (error) {
      if (folderProblemOf(error) !== "missing") throw error;
    }
  }
}

/** A temp file `writeAtomic` names `.<name>.<uuid>.tmp`. */
const TEMP_FILE = /^\.[^/\\]+\.[0-9a-f]{8}-[0-9a-f-]{27}\.tmp$/;

/** Temp files a quit or a crash left mid-write (one pass runs at a time). */
async function sweepTemp(fs: BackupFs, folder: string) {
  for (const dir of [folder, childPath(folder, BACKUP_ASSETS_DIR)])
    for (const name of await fs.list(dir))
      if (TEMP_FILE.test(name)) await fs.remove(join(dir, name));
}

async function removeStem(fs: BackupFs, folder: string, stem: string) {
  for (const name of Object.values(docFileNames(stem)))
    await fs.remove(childPath(folder, name));
}

/**
 * One pass over `docs` into `folder`. `force` mirrors documents changed in
 * the last {@link MIRROR_SETTLE_MS} too (Back up now).
 */
export async function runMirror(
  folder: string,
  docs: readonly MirrorDoc[],
  deps: MirrorDeps,
  { force = false }: { force?: boolean } = {},
): Promise<MirrorResult> {
  const { fs } = deps;
  try {
    if (!(await fs.isDirectory(folder)))
      return { ok: false, problem: "missing" };
    await sweepTemp(fs, folder);
    const manifest = await readManifest(fs, folder);
    let assets: AssetIndex | null = null;
    let written = 0;
    let markdownFailed = 0;
    let moved = 0;
    let pending = 0;
    let unsaved = 0;
    const save = async () => {
      if (unsaved === 0) return;
      await saveManifest(fs, folder, manifest);
      unsaved = 0;
    };

    // Which document each stem belongs to, so two never share files.
    const owners = new Map<string, string>();
    for (const [id, entry] of manifest.docs)
      owners.set(nameKey(entry.stem), id);
    const stemFor = (title: string, id: string) => {
      const short = mirrorStem(title, id);
      const owner = owners.get(nameKey(short));
      return owner === undefined || owner === id
        ? short
        : mirrorStem(title, id, true);
    };

    const live = new Set<string>();
    for (const doc of docs) {
      const id = doc.id.toLowerCase();
      live.add(id);
      if (deps.stopped()) {
        pending += 1;
        continue;
      }
      const stem = stemFor(doc.title, id);
      const entry = manifest.docs.get(id);
      if (entry && entry.modifiedAt === doc.modifiedAt && entry.stem === stem)
        continue;
      if (!force && deps.now() - doc.modifiedAt < MIRROR_SETTLE_MS) {
        pending += 1;
        continue;
      }
      let state: Uint8Array;
      let identity: { lineage: string; schema: number };
      try {
        [state, identity] = await Promise.all([
          deps.state(id),
          deps.identity(id),
        ]);
      } catch {
        // Deleted while the pass ran, or storage is restarting: next pass.
        pending += 1;
        continue;
      }
      let markdown: string | null = null;
      try {
        markdown = await deps.render({
          state,
          tags: doc.tags,
          createdAt: doc.createdAt,
          modifiedAt: doc.modifiedAt,
        });
      } catch {
        markdownFailed += 1;
      }
      assets ??= await readAssetIndex(fs, folder);
      await writeDocFiles(
        fs,
        folder,
        stem,
        { state, ...identity, markdown },
        deps.now(),
        assets,
        deps.readAsset,
      );
      // Renamed: the old files go once the new ones are there.
      if (entry && entry.stem !== stem)
        await removeStem(fs, folder, entry.stem);
      manifest.docs.set(id, { stem, modifiedAt: doc.modifiedAt });
      owners.set(nameKey(stem), id);
      written += 1;
      unsaved += 1;
      if (unsaved >= SAVE_EVERY) await save();
    }

    if (!deps.stopped()) {
      // Deleted forever: the files move to `Deleted/` for 30 days.
      for (const [id, entry] of manifest.docs) {
        if (live.has(id)) continue;
        await moveToDeleted(fs, folder, entry.stem);
        manifest.docs.delete(id);
        manifest.deleted.set(entry.stem, deps.now());
        moved += 1;
        unsaved += 1;
      }
      const deletedDir = childPath(folder, DELETED_DIR);
      for (const [stem, at] of manifest.deleted) {
        if (deps.now() - at < DELETED_RETENTION_MS) continue;
        await removeStem(fs, deletedDir, stem);
        manifest.deleted.delete(stem);
        unsaved += 1;
      }
    }
    // "Last backup" moves when a pass changed something, was asked for
    // (Back up now) or is the folder's first, so an unchanged library
    // doesn't rewrite a synced folder every few minutes.
    if (pending === 0 && (unsaved > 0 || force || manifest.at === null)) {
      manifest.at = deps.now();
      unsaved += 1;
    }
    await save();
    return {
      ok: true,
      written,
      markdownFailed,
      moved,
      pending,
      lastBackup: manifest.at,
    };
  } catch (error) {
    return { ok: false, problem: folderProblemOf(error) ?? "unavailable" };
  }
}
