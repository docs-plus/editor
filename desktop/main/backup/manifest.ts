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
import { isSafeName } from "./names";

export const MANIFEST_VERSION = 1;
/** A manifest larger than this is ignored (about 40,000 documents). */
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MirrorEntry = { stem: string; modifiedAt: number };

export type MirrorManifest = {
  v: number;
  /** When a pass last finished with nothing left over (epoch ms). */
  at: number | null;
  /** docId → what the folder holds for it. */
  docs: Map<string, MirrorEntry>;
  /** A stem in `Deleted/` → when it moved there (epoch ms). */
  deleted: Map<string, number>;
};

export function emptyManifest(): MirrorManifest {
  return {
    v: MANIFEST_VERSION,
    at: null,
    docs: new Map(),
    deleted: new Map(),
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
  for (const [id, value] of Object.entries(recordOf(root.docs))) {
    const entry = recordOf(value);
    if (UUID.test(id) && isSafeName(entry.stem) && isTime(entry.modifiedAt))
      manifest.docs.set(id.toLowerCase(), {
        stem: entry.stem,
        modifiedAt: entry.modifiedAt,
      });
  }
  for (const [stem, at] of Object.entries(recordOf(root.deleted)))
    if (isSafeName(stem) && isTime(at)) manifest.deleted.set(stem, at);
  return manifest;
}

export function serializeManifest(manifest: MirrorManifest): string {
  return `${JSON.stringify(
    {
      v: MANIFEST_VERSION,
      at: manifest.at,
      docs: Object.fromEntries(manifest.docs),
      deleted: Object.fromEntries(manifest.deleted),
    },
    null,
    1,
  )}\n`;
}
