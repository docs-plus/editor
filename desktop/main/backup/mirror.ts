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
 *   library that answered, and that listed it (`library` in the
 *   manifest). A library that suddenly lacks many documents (an empty
 *   library, a repair) moves nothing: the pass holds them back and says so.
 * - `Deleted/` and `assets/` are never written through a link.
 */

import { join } from "node:path";

import { nameKey } from "@/lib/filenames";

import type { RenderedMarkdown } from "../../backup-thread/protocol";
import {
  type AssetIndex,
  assertNotLink,
  type BackupFs,
  ensureDir,
  type FolderProblem,
  folderProblemOf,
  readAssetIndex,
  type WrittenDoc,
  writeDocFiles,
} from "./doc-files";
import {
  adoptStems,
  claimManifest,
  emptyManifest,
  type MirrorEntry,
  type MirrorManifest,
  moveRefsToDeleted,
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
import { TEMP_FILE } from "./node-backup-fs";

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
/** The manifest is saved at most this often during a pass, and at the end. */
export const MIRROR_SAVE_MS = 2_000;
/**
 * The brake on moves to `Deleted/`: more than this share of the folder's
 * documents gone in one pass (and more than {@link BRAKE_MIN} of them), or
 * a library with no documents at all, moves nothing.
 */
export const BRAKE_SHARE = 0.2;
export const BRAKE_MIN = 10;

export type MirrorDeps = {
  fs: BackupFs;
  /** The document's merged state (storage `stateOf`). */
  state(docId: string): Promise<Uint8Array>;
  identity(docId: string): Promise<{ lineage: string; schema: number }>;
  /** Markdown and image refs, off main's thread; rejects when it can't. */
  render(input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }): Promise<RenderedMarkdown>;
  readAsset(hex: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
  now(): number;
  /** True once the pass should stop (quit, folder changed). */
  stopped(): boolean;
  /** This library's id (`meta.library_id`): whose entries the manifest lists. */
  libraryId: string;
  /** Wall-clock milliseconds, for spacing manifest saves (defaults to `Date.now`). */
  clock?: () => number;
};

export type MirrorOptions = {
  /** Mirror documents changed in the last {@link MIRROR_SETTLE_MS} too (Back up now). */
  force?: boolean;
  /** Sweep temp files a quit left (the folder's first pass this session). */
  sweep?: boolean;
  /**
   * The folder had a manifest before: without one now, it isn't the folder
   * it was (an unplugged drive's empty mount point), so nothing is written.
   */
  requireManifest?: boolean;
  /** Move every held document's files to `Deleted/` now (Settings' action). */
  releaseHeld?: boolean;
  /**
   * `docs` is only part of the library (Show in Finder for one document):
   * nothing is treated as deleted, and "Last backup" doesn't move.
   */
  partial?: boolean;
  /**
   * Documents written even when the manifest says their files are current
   * (Show in Finder found them missing: deleted by hand, or a failed write).
   */
  rewrite?: readonly string[];
  /**
   * Move, hold or purge nothing (a restore is reading files from the
   * folder): documents are still written, and gone ones are looked at again
   * next pass.
   */
  holdMoves?: boolean | (() => boolean);
  /**
   * Stems a restore just brought back into this library: their files move
   * to `Deleted/` (the restored documents are written under new stems).
   */
  adopt?: readonly string[];
};

/** `assets/` is cleaned up at most this often (image store §5.4: weekly). */
export const ASSETS_GC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/** Held documents move to `Deleted/` after this many stable passes. */
export const HELD_RELEASE_PASSES = 3;
/** …and only once they have been held this long. */
export const HELD_RELEASE_MS = 24 * 60 * 60 * 1000;

export type MirrorResult =
  | {
      ok: true;
      /** Documents whose files were written this pass. */
      written: number;
      /** Documents whose Markdown couldn't be made (the `.tinydoc` was). */
      markdownFailed: number;
      /** Documents whose files couldn't be written (tried again next pass). */
      failed: number;
      /** Documents moved to `Deleted/`. */
      moved: number;
      /** Documents gone from the library but held back by the brake. */
      heldBack: number;
      /** Image files this library wrote that nothing links to, removed. */
      assetsRemoved: number;
      /** Documents left for the next pass (being edited, or stopped). */
      pending: number;
      /** When the folder was last brought up to date, if ever. */
      lastBackup: number | null;
    }
  | { ok: false; problem: FolderProblem | "unavailable" };

const MAX_MANIFEST_READ = 8 * 1024 * 1024;

/** The folder's manifest, and whether there was one. */
export async function readManifest(
  fs: BackupFs,
  folder: string,
): Promise<MirrorManifest & { found: boolean }> {
  try {
    const text = await fs.readText(
      childPath(folder, MIRROR_MANIFEST),
      MAX_MANIFEST_READ,
    );
    return { ...parseManifest(text), found: text !== null };
  } catch {
    return { ...emptyManifest(), found: false };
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

/** Our image links in a `.md`: `assets/<hex>.<ext>` after `(`, `"` or `'`. */
const ASSET_LINK =
  /(?<=[("'])assets\/(?=[0-9a-f]{64}\.(?:png|jpg|gif|webp)\b)/g;

/**
 * Moves a stem's files into `Deleted/` (whichever exist). The `.md` is
 * rewritten there so its images still resolve (`../assets/…`).
 */
async function moveToDeleted(fs: BackupFs, folder: string, stem: string) {
  const deleted = childPath(folder, DELETED_DIR);
  await ensureDir(fs, deleted);
  const names = docFileNames(stem);
  try {
    await fs.rename(
      childPath(folder, names.tinydoc),
      childPath(deleted, names.tinydoc),
    );
  } catch (error) {
    if (folderProblemOf(error) !== "missing") throw error;
  }
  const md = await fs.readText(childPath(folder, names.md), MAX_MD_READ);
  if (md === null) return;
  await fs.writeAtomic(
    childPath(deleted, names.md),
    md.replace(ASSET_LINK, "../assets/"),
  );
  await fs.remove(childPath(folder, names.md));
}

/** A `.md` larger than this is moved as it is (never read whole). */
const MAX_MD_READ = 64 * 1024 * 1024;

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
 * The files of a renamed document's old stem, once the new ones are
 * written. A rename that only changes case or normalisation (`Q4` → `q4`)
 * wrote over the same file on a case-insensitive disk, so the old name is
 * removed only when it is still there as a separate entry; otherwise that
 * one entry is renamed to the new case.
 */
async function removeOldStem(
  fs: BackupFs,
  folder: string,
  oldStem: string,
  newStem: string,
) {
  if (nameKey(oldStem) !== nameKey(newStem))
    return removeStem(fs, folder, oldStem);
  const present = new Set(await fs.list(folder));
  const oldNames = docFileNames(oldStem);
  const newNames = docFileNames(newStem);
  for (const key of ["tinydoc", "md"] as const) {
    const [from, to] = [oldNames[key], newNames[key]];
    if (from === to || !present.has(from)) continue;
    // Case-sensitive disk: two entries, so the old one goes. Otherwise
    // the write landed on the old entry: rename it to the new case.
    if (present.has(to)) await fs.remove(childPath(folder, from));
    else await fs.rename(childPath(folder, from), childPath(folder, to));
  }
}

/** One pass over `docs` (the library's documents, live and in the Trash) into `folder`. */
export async function runMirror(
  folder: string,
  docs: readonly MirrorDoc[],
  deps: MirrorDeps,
  {
    force = false,
    sweep = true,
    requireManifest = false,
    releaseHeld = false,
    holdMoves = false,
    adopt = [],
    partial = false,
    rewrite = [],
  }: MirrorOptions = {},
): Promise<MirrorResult> {
  const { fs } = deps;
  const clock = deps.clock ?? Date.now;
  try {
    if (!(await fs.isDirectory(folder)))
      return { ok: false, problem: "missing" };
    const manifest = await readManifest(fs, folder);
    if (requireManifest && !manifest.found)
      return { ok: false, problem: "missing" };
    await assertNotLink(fs, childPath(folder, DELETED_DIR));
    await assertNotLink(fs, childPath(folder, BACKUP_ASSETS_DIR));
    if (sweep) await sweepTemp(fs, folder);
    let assets: AssetIndex | null = null;
    let written = 0;
    let markdownFailed = 0;
    let moved = 0;
    let heldBack = 0;
    let pending = 0;
    let failed = 0;
    let assetsRemoved = 0;
    // Another library's entries (a reinstall) are kept, never moved.
    let unsaved = claimManifest(manifest, deps.libraryId) ? 1 : 0;
    // Files a restore brought back: their documents are written under new
    // stems, so the old files go to `Deleted/` (a restore never leaves two
    // current copies of one document in the folder).
    const origins = new Map(manifest.others);
    for (const stem of adoptStems(manifest, adopt)) {
      try {
        await moveToDeleted(fs, folder, stem);
        manifest.deleted.set(stem, deps.now());
      } catch (error) {
        if (folderProblemOf(error) === "unsafe") throw error;
        manifest.others.set(stem, origins.get(stem) ?? "");
        failed += 1;
      }
      unsaved += 1;
    }
    let savedAt = clock();
    const save = async () => {
      if (unsaved === 0) return;
      await saveManifest(fs, folder, manifest);
      unsaved = 0;
      savedAt = clock();
    };

    // Which document each stem belongs to, so two never share files.
    const owners = new Map<string, string>();
    for (const [id, entry] of manifest.docs)
      owners.set(nameKey(entry.stem), id);
    // Another library's stems are never this one's. This library's own
    // former stems (a shared folder another computer claimed meanwhile)
    // are taken back by the documents that write them again.
    for (const [stem, origin] of manifest.others)
      if (origin !== deps.libraryId) owners.set(nameKey(stem), "");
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
      // Held while it was gone, and back now (a repair, a restore).
      if (entry?.held !== undefined) {
        delete entry.held;
        unsaved += 1;
      }
      if (
        entry &&
        entry.modifiedAt === doc.modifiedAt &&
        entry.stem === stem &&
        entry.md !== false &&
        !rewrite.includes(id)
      )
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
      let rendered: RenderedMarkdown = { markdown: null, hexes: [] };
      try {
        rendered = await deps.render({
          state,
          tags: doc.tags,
          createdAt: doc.createdAt,
          modifiedAt: doc.modifiedAt,
        });
      } catch {
        // Stopped mid-document (quit, folder changed): next pass.
        if (deps.stopped()) {
          pending += 1;
          continue;
        }
        // The thread failed on this document: the `.tinydoc` is still
        // written, with the images its last good render linked.
        rendered = { markdown: null, hexes: manifest.docRefs.get(id) ?? [] };
      }
      if (rendered.markdown === null) markdownFailed += 1;
      assets ??= await readAssetIndex(fs, folder);
      let wroteFiles: WrittenDoc;
      try {
        wroteFiles = await writeDocFiles(
          fs,
          folder,
          stem,
          { state, ...identity, ...rendered },
          deps.now(),
          assets,
          deps.readAsset,
        );
      } catch (error) {
        // One file failing (a locked or read-only file, a name the disk
        // refuses) doesn't end the pass; the manifest write at the end is
        // the folder's own probe. A link where a subfolder should be does.
        if (folderProblemOf(error) === "unsafe") throw error;
        failed += 1;
        continue;
      }
      if (manifest.imageTracking) {
        for (const [hex, name] of wroteFiles.wrote)
          if (!manifest.otherAssets.has(hex)) manifest.assets.set(hex, name);
        // Until a failed `.md` is written again, keep what the old one
        // linked as well: never fewer links than files.
        const before =
          rendered.markdown === null ? (manifest.docRefs.get(id) ?? []) : [];
        manifest.docRefs.set(id, [...new Set([...before, ...wroteFiles.refs])]);
      }
      if (entry && entry.stem !== stem)
        try {
          await removeOldStem(fs, folder, entry.stem, stem);
        } catch (error) {
          if (folderProblemOf(error) === "unsafe") throw error;
          failed += 1;
        }
      if (manifest.others.get(stem) === deps.libraryId) {
        manifest.others.delete(stem);
        unsaved += 1;
      }
      manifest.docs.set(id, {
        stem,
        modifiedAt: doc.modifiedAt,
        // A `.md` that couldn't be made is tried again next pass.
        ...(rendered.markdown === null ? { md: false as const } : {}),
      });
      owners.set(nameKey(stem), id);
      written += 1;
      unsaved += 1;
      if (clock() - savedAt >= MIRROR_SAVE_MS) await save();
    }

    // Read now, not at the start: a restore may have begun while this
    // pass rendered documents.
    const movesHeld = typeof holdMoves === "function" ? holdMoves() : holdMoves;
    if (!deps.stopped() && !partial && !movesHeld) {
      // Deleted forever: the files move to `Deleted/` for 30 days. The
      // brake looks only at documents that went missing since the last
      // pass: when too many went at once (or the library is empty) they
      // are held, then released after a few stable passes or by Settings.
      const gone = [...manifest.docs].filter(([id]) => !live.has(id));
      const newlyGone = gone.filter(([, entry]) => entry.held === undefined);
      const braked =
        newlyGone.length > 0 &&
        (live.size === 0 ||
          (newlyGone.length > BRAKE_MIN &&
            newlyGone.length > BRAKE_SHARE * manifest.docs.size));
      const toMove: Array<[string, MirrorEntry]> = [];
      for (const [id, entry] of gone) {
        if (releaseHeld) toMove.push([id, entry]);
        else if (entry.held === undefined) {
          if (braked) {
            entry.held = 1;
            entry.heldSince = deps.now();
            unsaved += 1;
          } else toMove.push([id, entry]);
        } else if (live.size > 0 && !braked) {
          // Stable: nothing more went missing this pass. Released only
          // after a few such passes *and* a day, so Back up now pressed
          // three times can't release them; sooner is Settings' button.
          entry.held += 1;
          unsaved += 1;
          const since = entry.heldSince ?? deps.now();
          entry.heldSince = since;
          if (
            entry.held > HELD_RELEASE_PASSES &&
            deps.now() - since >= HELD_RELEASE_MS
          )
            toMove.push([id, entry]);
        }
      }
      for (const [id, entry] of toMove) {
        try {
          await moveToDeleted(fs, folder, entry.stem);
        } catch (error) {
          if (folderProblemOf(error) === "unsafe") throw error;
          failed += 1;
          continue;
        }
        manifest.docs.delete(id);
        manifest.deleted.set(entry.stem, deps.now());
        moveRefsToDeleted(manifest, id, entry.stem);
        moved += 1;
        unsaved += 1;
      }
      for (const entry of manifest.docs.values())
        if (entry.held !== undefined) heldBack += 1;
      const deletedDir = childPath(folder, DELETED_DIR);
      for (const [stem, at] of manifest.deleted) {
        if (deps.now() - at < DELETED_RETENTION_MS) continue;
        try {
          await removeStem(fs, deletedDir, stem);
        } catch (error) {
          if (folderProblemOf(error) === "unsafe") throw error;
          failed += 1;
          continue;
        }
        manifest.deleted.delete(stem);
        manifest.deletedRefs.delete(stem);
        unsaved += 1;
      }
      // Weekly: image files this library wrote that no current, held or
      // `Deleted/` copy links to any more (image store §5.4).
      // Never after a pass that failed a file: what it links may not be on
      // record yet. (A failed `.md` keeps its old links on record too.)
      if (
        manifest.imageTracking &&
        failed === 0 &&
        (manifest.gcAt === null ||
          deps.now() - manifest.gcAt >= ASSETS_GC_INTERVAL_MS)
      ) {
        const linked = new Set<string>();
        for (const refs of [
          ...manifest.docRefs.values(),
          ...manifest.deletedRefs.values(),
        ])
          for (const hex of refs) linked.add(hex);
        const assetsDir = childPath(folder, BACKUP_ASSETS_DIR);
        // A link where `assets/` should be: delete nothing through it.
        await assertNotLink(fs, assetsDir);
        for (const [hex, name] of manifest.assets) {
          if (linked.has(hex) || manifest.otherAssets.has(hex)) continue;
          try {
            await fs.remove(childPath(assetsDir, name));
          } catch (error) {
            if (folderProblemOf(error) === "unsafe") throw error;
            failed += 1;
            continue;
          }
          manifest.assets.delete(hex);
          assetsRemoved += 1;
        }
        manifest.gcAt = deps.now();
        unsaved += 1;
      }
    }
    // Files failed: the manifest write is the probe that tells a folder
    // problem (it fails too) from a per-file one (it doesn't).
    if (failed > 0) unsaved += 1;
    // "Last backup" moves when a pass changed something, was asked for
    // (Back up now) or is the folder's first, so an unchanged library
    // doesn't rewrite a synced folder every few minutes.
    if (
      !partial &&
      pending === 0 &&
      failed === 0 &&
      (unsaved > 0 || force || manifest.at === null)
    ) {
      manifest.at = deps.now();
      unsaved += 1;
    }
    await save();
    return {
      ok: true,
      written,
      markdownFailed,
      failed,
      moved,
      heldBack,
      assetsRemoved,
      pending,
      lastBackup: manifest.at,
    };
  } catch (error) {
    return { ok: false, problem: folderProblemOf(error) ?? "unavailable" };
  }
}
