/**
 * The mirror's record of what it wrote (`.tinydocy-backup.json` in the
 * backup folder): for each document, its file stem and the `modified_at`
 * it was mirrored at; for each copy moved to `Deleted/`, when. Kept with
 * the files, so a new folder starts empty and mirrors everything, and the
 * library needs no new column.
 *
 * Read forgivingly and never trusted: an entry whose id isn't a UUID or
 * whose stem isn't one safe name ({@link isSafeName}) is dropped, so a
 * hand-edited or synced manifest can only cost a re-mirror, never a write
 * or a move outside the folder. Pure.
 */
import { assetHexOf, isSafeName } from "./names";

const HEX64 = /^[0-9a-f]{64}$/;
/** `MAX_ASSET_HASHES`: more refs than a document may hold are cut. */
const MAX_REFS_PER_STEM = 10_000;

export const MANIFEST_VERSION = 1;
/** A manifest larger than this is ignored (about 40,000 documents). */
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MirrorEntry = {
  stem: string;
  modifiedAt: number;
  /** False when the `.md` couldn't be made: the next pass tries again. */
  md?: false;
  /**
   * The document is gone from the library but the brake kept its files in
   * place: how many passes it has been held (released after a few stable
   * passes, or by Settings' "Move to Deleted").
   */
  held?: number;
  /** When the brake first held it (epoch ms): it waits a day as well. */
  heldSince?: number;
};

/** A stem of ours ends in its document's short or full id (`mirrorStem`). */
const STEM_ID = /-([0-9a-f]{8}|[0-9a-f]{32})$/;

/**
 * True when `stem` is a safe name ending in `id`'s short or full hex, so
 * a manifest entry can only ever name a file the mirror itself made for
 * that document, never a person's own `notes.md`.
 */
export function stemMatchesId(stem: unknown, id: string): stem is string {
  if (!isSafeName(stem)) return false;
  const suffix = STEM_ID.exec(stem)?.[1];
  const hex = id.toLowerCase().replaceAll("-", "");
  return suffix === hex || suffix === hex.slice(0, 8);
}

/** A safe name shaped like one of our stems (for `others` and `Deleted/`). */
export const isMirrorStem = (stem: unknown): stem is string =>
  isSafeName(stem) && STEM_ID.test(stem);

export type MirrorManifest = {
  v: number;
  /**
   * The library whose documents `docs` lists (`meta.library_id`). A
   * different library (a reinstall, a folder another computer also uses)
   * adopts the folder without touching the files listed for the old one.
   */
  library: string | null;
  /** When a pass last finished with nothing left over (epoch ms). */
  at: number | null;
  /** docId → what the folder holds for it. */
  docs: Map<string, MirrorEntry>;
  /** A stem in `Deleted/` → when it moved there (epoch ms). */
  deleted: Map<string, number>;
  /**
   * Stems written for another library, never moved or deleted by this
   * one (until a restore adopts them, `adoptStems`).
   */
  others: Set<string>;
  /**
   * Image files in `assets/` this library wrote (hex → file name): the
   * only ones its cleanup may delete (image store §5.4 "Backup asset GC").
   */
  assets: Map<string, string>;
  /** Images another library wrote here: never deleted by this one. */
  otherAssets: Set<string>;
  /** The images each stem's files link to (current, held and `Deleted/`). */
  refs: Map<string, string[]>;
  /** When `assets/` was last cleaned up (epoch ms). */
  gcAt: number | null;
};

export function emptyManifest(): MirrorManifest {
  return {
    v: MANIFEST_VERSION,
    library: null,
    at: null,
    docs: new Map(),
    deleted: new Map(),
    others: new Set(),
    assets: new Map(),
    otherAssets: new Set(),
    refs: new Map(),
    gcAt: null,
  };
}

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Parses the file; anything unreadable reads as an empty manifest. */
export function parseManifest(text: string | null): MirrorManifest {
  const manifest = emptyManifest();
  if (text === null || text.length > MAX_MANIFEST_BYTES) return manifest;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return manifest;
  }
  const root = recordOf(raw);
  // A newer build's manifest: start over rather than misread it.
  if (root.v !== MANIFEST_VERSION) return manifest;
  if (isTime(root.at)) manifest.at = root.at;
  if (
    typeof root.library === "string" &&
    /^[A-Za-z0-9_-]{1,64}$/.test(root.library)
  )
    manifest.library = root.library;
  for (const [id, value] of Object.entries(recordOf(root.docs))) {
    const entry = recordOf(value);
    if (
      UUID.test(id) &&
      stemMatchesId(entry.stem, id) &&
      isTime(entry.modifiedAt)
    )
      manifest.docs.set(id.toLowerCase(), {
        stem: entry.stem,
        modifiedAt: entry.modifiedAt,
        ...(entry.md === false ? { md: false as const } : {}),
        ...(typeof entry.held === "number" &&
        Number.isSafeInteger(entry.held) &&
        entry.held > 0
          ? { held: Math.min(entry.held, 1_000) }
          : {}),
        ...(isTime(entry.heldSince) ? { heldSince: entry.heldSince } : {}),
      });
  }
  for (const [stem, at] of Object.entries(recordOf(root.deleted)))
    if (isMirrorStem(stem) && isTime(at)) manifest.deleted.set(stem, at);
  if (Array.isArray(root.others))
    for (const stem of root.others)
      if (isMirrorStem(stem)) manifest.others.add(stem);
  for (const [hex, name] of Object.entries(recordOf(root.assets)))
    if (HEX64.test(hex) && typeof name === "string" && assetHexOf(name) === hex)
      manifest.assets.set(hex, name);
  if (Array.isArray(root.otherAssets))
    for (const hex of root.otherAssets)
      if (typeof hex === "string" && HEX64.test(hex))
        manifest.otherAssets.add(hex);
  for (const [stem, list] of Object.entries(recordOf(root.refs)))
    if (isMirrorStem(stem) && Array.isArray(list))
      manifest.refs.set(
        stem,
        list
          .filter(
            (hex): hex is string => typeof hex === "string" && HEX64.test(hex),
          )
          .slice(0, MAX_REFS_PER_STEM),
      );
  if (isTime(root.gcAt)) manifest.gcAt = root.gcAt;
  return manifest;
}

export function serializeManifest(manifest: MirrorManifest): string {
  return `${JSON.stringify(
    {
      v: MANIFEST_VERSION,
      library: manifest.library,
      at: manifest.at,
      docs: Object.fromEntries(manifest.docs),
      deleted: Object.fromEntries(manifest.deleted),
      others: [...manifest.others],
      assets: Object.fromEntries(manifest.assets),
      otherAssets: [...manifest.otherAssets],
      refs: Object.fromEntries(manifest.refs),
      gcAt: manifest.gcAt,
    },
    null,
    1,
  )}\n`;
}

/**
 * Adopts stems a restore brought back into this library (their documents
 * now have new ids and new stems): they leave `others`, and the caller
 * moves their files to `Deleted/`. The same for this library's own held
 * or deleted entries with that stem. Returns the stems adopted.
 */
export function adoptStems(
  manifest: MirrorManifest,
  stems: Iterable<string>,
): string[] {
  const adopted: string[] = [];
  for (const stem of stems) {
    if (!isMirrorStem(stem)) continue;
    if (manifest.others.delete(stem)) {
      adopted.push(stem);
      continue;
    }
    for (const [id, entry] of manifest.docs)
      if (entry.stem === stem && entry.held !== undefined) {
        manifest.docs.delete(id);
        adopted.push(stem);
      }
  }
  return adopted;
}

/**
 * Makes `manifest` this library's. Entries written for another library
 * (or before the manifest named one) become `others`: kept as they are,
 * so an empty new library never moves a reinstall's backups to `Deleted/`.
 * True when anything changed.
 */
export function claimManifest(
  manifest: MirrorManifest,
  libraryId: string,
): boolean {
  if (manifest.library === libraryId) return false;
  for (const entry of manifest.docs.values()) manifest.others.add(entry.stem);
  // Images the old library wrote are never this one's to delete.
  for (const hex of manifest.assets.keys()) manifest.otherAssets.add(hex);
  manifest.assets.clear();
  manifest.docs.clear();
  manifest.library = libraryId;
  return true;
}
