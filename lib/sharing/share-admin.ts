import type { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import * as Y from "yjs";

import {
  copyShareAssetFiles,
  deleteUnlinkedAssets,
  restoreShareAssets,
  shareAssetHashes,
} from "@/lib/sharing/share-admin-assets";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  actionShareReports,
  bootstrapShareReportsTable,
  listShareReports,
  reportsForShare,
  resolveShareReport,
  type ShareReportRow,
} from "@/lib/sharing/share-reports";
import { endShare, getShare, type ShareRow } from "@/lib/sharing/share-store";

/**
 * The operator's share tool (plan §6 "Operator tool", P4.2e), as functions
 * over the shared SQLite file; `scripts/share-admin.ts` is the command
 * line. It runs in its own process next to the Hocus server, which closes
 * the connections of a share ended here within `SHARE_ENDED_POLL_SECONDS`.
 *
 * Evidence (`export`, `end --preserve`) is written to folders only the
 * server's user can read (0700, files 0600), never into the serving path.
 * Token hashes and the creator's IP hash never leave the database.
 */

/** A share row without its token hashes or creator IP hash. */
export type ShareSummary = Omit<
  ShareRow,
  "edit_hash" | "view_hash" | "owner_hash" | "created_ip_hash"
>;

export type ReportListing = ShareReportRow & {
  share_status: ShareRow["status"] | "unknown";
};

export type DocumentDigest = {
  bytes: number;
  /** One line per text block, in document order. */
  lines: string[];
  /** Image sources; `data:` URLs are shortened to their type and size. */
  images: string[];
};

export type ShareInspection = {
  share: ShareSummary;
  reports: ShareReportRow[];
  document: DocumentDigest | null;
};

const SHARE_EXPORT_FILES = {
  state: "document.ystate",
  text: "document.txt",
  share: "share.json",
  reports: "reports.json",
} as const;

/**
 * False when sharing never ran on this database (no `shares` table): the
 * tool then changes nothing, so a dark deploy's schema stays untouched.
 * Otherwise adds the reports table if this server build predates it.
 */
export function prepareShareAdmin(db: Database): boolean {
  const hasShares = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shares'",
    )
    .get();
  if (!hasShares) return false;
  bootstrapShareReportsTable(db);
  return true;
}

export function summarizeShare(row: ShareRow): ShareSummary {
  const {
    edit_hash: _edit,
    view_hash: _view,
    owner_hash: _owner,
    created_ip_hash: _ip,
    ...summary
  } = row;
  return summary;
}

export function listReports(
  db: Database,
  options: { all?: boolean; limit?: number } = {},
): ReportListing[] {
  return listShareReports(db, options).map((report) => ({
    ...report,
    share_status: getShare(db, report.share_id)?.status ?? "unknown",
  }));
}

/** The stored Yjs state of a share, or null. */
export function readDocumentState(
  db: Database,
  shareId: string,
): Uint8Array | null {
  const row = db
    .prepare('SELECT data FROM "documents" WHERE name = ?')
    .get(shareDocumentName(shareId)) as { data: Uint8Array } | null;
  return row?.data ?? null;
}

function describeImage(src: string): string {
  if (!src.startsWith("data:")) return src.slice(0, 300);
  const type = src.slice(5, src.indexOf(";") > 0 ? src.indexOf(";") : 40);
  return `data:${type} (${src.length} characters)`;
}

/**
 * The text and image sources of a stored Yjs state, walked without the
 * editor schema, so it reads any document, including one with nodes this
 * build doesn't know (the evidence must never fail to open).
 */
export function digestDocument(state: Uint8Array): DocumentDigest {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const lines: string[] = [];
  const images: string[] = [];
  const visit = (element: Y.XmlElement | Y.XmlFragment) => {
    if (element instanceof Y.XmlElement) {
      const src = element.getAttribute("src");
      if (typeof src === "string" && src) images.push(describeImage(src));
    }
    let text = "";
    for (const child of element.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const op of child.toDelta() as { insert: unknown }[]) {
          if (typeof op.insert === "string") text += op.insert;
        }
      } else if (child instanceof Y.XmlElement) {
        visit(child);
      }
    }
    if (text) lines.push(text);
  };
  visit(doc.getXmlFragment("default"));
  doc.destroy();
  return { bytes: state.byteLength, lines, images };
}

export function inspectShare(
  db: Database,
  shareId: string,
): ShareInspection | null {
  const share = getShare(db, shareId);
  if (!share) return null;
  const state = readDocumentState(db, shareId);
  return {
    share: summarizeShare(share),
    reports: reportsForShare(db, shareId),
    document: state ? digestDocument(state) : null,
  };
}

function writePrivate(file: string, data: string | Uint8Array): void {
  writeFileSync(file, data, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * Writes a share's evidence to `dir`: the stored Yjs state as is, its
 * text, the share row (no hashes) and its reports. Returns the folder, or
 * null when the share is unknown.
 */
export function exportShare(
  db: Database,
  shareId: string,
  dir: string,
  /** The asset store (`dirname(DB_PATH)/assets`); its files join the export. */
  assetsDir?: string,
): string | null {
  const inspection = inspectShare(db, shareId);
  if (!inspection) return null;
  makePrivateDir(dir);
  const state = readDocumentState(db, shareId);
  if (state) {
    writePrivate(path.join(dir, SHARE_EXPORT_FILES.state), state);
  }
  const document = inspection.document;
  writePrivate(
    path.join(dir, SHARE_EXPORT_FILES.text),
    document
      ? [...document.lines, "", "Images:", ...document.images].join("\n")
      : "(no stored document)\n",
  );
  writeShareSummary(db, shareId, dir);
  writePrivate(
    path.join(dir, SHARE_EXPORT_FILES.reports),
    `${JSON.stringify(inspection.reports, null, 2)}\n`,
  );
  if (assetsDir) copyShareAssetFiles(db, shareId, assetsDir, dir);
  return dir;
}

/** Writes `share.json`: the row without hashes, and when it was written. */
function writeShareSummary(
  db: Database,
  shareId: string,
  dir: string,
  overrides: Partial<ShareSummary> = {},
): void {
  const share = getShare(db, shareId);
  if (!share) return;
  writePrivate(
    path.join(dir, SHARE_EXPORT_FILES.share),
    `${JSON.stringify(
      {
        ...summarizeShare(share),
        ...overrides,
        exported_at: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
}

/** The `share_id` and `ended_at` a preserved copy was made for, or null. */
function readPreservedSummary(
  dir: string,
): { share_id: unknown; ended_at: unknown } | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(dir, SHARE_EXPORT_FILES.share), "utf8"),
    );
    return parsed && typeof parsed === "object"
      ? (parsed as { share_id: unknown; ended_at: unknown })
      : null;
  } catch {
    return null;
  }
}

/**
 * The quarantine root, `<dirname DB_PATH>/quarantine/`: next to `assets/`,
 * never inside it, so the asset sweep never walks it.
 */
export function quarantineRoot(baseDir: string): string {
  return path.join(baseDir, "quarantine");
}

/** The quarantine folder for one share (`end --preserve`, `restore`). */
export function quarantineDir(baseDir: string, shareId: string): string {
  return path.join(quarantineRoot(baseDir), shareId);
}

/** Where `restore` keeps the copy it used: `exports/<id>-restored-<time>/`. */
export function restoredCopyDir(
  baseDir: string,
  shareId: string,
  at: Date = new Date(),
): string {
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return path.join(baseDir, "exports", `${shareId}-restored-${stamp}`);
}

/** A timestamped folder for `export` under `baseDir/exports/`. */
export function exportDir(
  baseDir: string,
  shareId: string,
  at: Date = new Date(),
): string {
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return path.join(baseDir, "exports", `${shareId}-${stamp}`);
}

export type TakedownResult =
  | {
      kind: "ended";
      preservedAt: string | null;
      reportsActioned: number;
      /** Image files deleted from the serving path (no other share links them). */
      assetsDeleted: number;
    }
  | {
      kind: "already-ended";
      reason: string | null;
      reportsActioned: number;
    }
  | { kind: "missing" };

/**
 * Takes a share down: with `preserve`, first writes its evidence to
 * `quarantineDir` (replacing any older copy; it stops if that fails), then
 * ends it as `removed`, which deletes the stored document and tombstones
 * its name, and marks its open reports `actioned`. The copy's `share.json`
 * then records this takedown's `ended_at`, which `restore` must match.
 * Without `preserve`, an older copy in `quarantineDir` is deleted, so a
 * share removed for good can't be restored from an earlier takedown. With
 * `assetsDir`, its images go too (S-A2): copied into the evidence first
 * when preserving, then deleted from the serving path unless another
 * share links the same bytes. The Hocus process closes live connections
 * on its next poll.
 */
export function takeDownShare(
  db: Database,
  shareId: string,
  {
    quarantineDir = null,
    preserve = false,
    assetsDir,
  }: {
    quarantineDir?: string | null;
    preserve?: boolean;
    assetsDir?: string;
  } = {},
  nowMs: number = Date.now(),
): TakedownResult {
  const share = getShare(db, shareId);
  if (!share) return { kind: "missing" };
  // Already gone (its owner stopped it, or it expired): nothing to take
  // down, but its open reports are settled.
  const alreadyEnded = (): TakedownResult => ({
    kind: "already-ended",
    reason: getShare(db, shareId)?.ended_reason ?? null,
    reportsActioned: actionShareReports(db, shareId, nowMs),
  });
  if (share.status === "ended") return alreadyEnded();
  if (quarantineDir) rmSync(quarantineDir, { recursive: true, force: true });
  const preservedAt =
    preserve && quarantineDir
      ? exportShare(db, shareId, quarantineDir, assetsDir)
      : null;
  // The copy records the takedown it belongs to before the share ends
  // (`endShare` stamps `ended_at` with this same `nowMs`), so no write after
  // the end can fail and leave a takedown that can't be restored.
  if (preservedAt) {
    writeShareSummary(db, shareId, preservedAt, {
      status: "ended",
      ended_reason: "removed",
      ended_at: nowMs,
    });
  }
  // Read before ending: ending drops the share's links.
  const hashes = shareAssetHashes(db, shareId);
  if (!endShare(db, shareId, "removed", nowMs)) return alreadyEnded();
  return {
    kind: "ended",
    preservedAt,
    reportsActioned: actionShareReports(db, shareId, nowMs),
    assetsDeleted: assetsDir ? deleteUnlinkedAssets(db, hashes, assetsDir) : 0,
  };
}

export type RestoreResult =
  | { kind: "restored"; assetsLinked: number; assetsBlocked: number }
  | { kind: "missing" }
  | { kind: "not-removed"; status: ShareRow["status"]; reason: string | null }
  | { kind: "no-preserved-copy"; expected: string };

/**
 * Undoes a takedown made by mistake: only a share ended as `removed`, and
 * only from the copy `end --preserve` kept in `preserveDir` for that same
 * takedown (its `share.json` names the share and the row's `ended_at`).
 * Brings back the stored document (a share that never stored one comes
 * back empty), lifts the tombstone and reopens the share as `committed`
 * with its old tokens, so its original link works again. Its expiry clock
 * restarts now. The copy then leaves quarantine (moved to `keepCopyAt`,
 * or deleted without it), so it can't be used twice. With `assetsDir`, its
 * preserved images come back too; blocked ones are linked without their
 * bytes (410). Shares ended any other way never come back.
 */
export function restoreShare(
  db: Database,
  shareId: string,
  preserveDir: string,
  {
    assetsDir,
    blockedDir,
    keepCopyAt,
    nowMs = Date.now(),
  }: {
    assetsDir?: string;
    /** `block-asset`'s evidence folder, to rebuild a blocked image's row. */
    blockedDir?: string;
    /** Where the used copy goes (kept as a record); deleted when unset. */
    keepCopyAt?: string;
    nowMs?: number;
  } = {},
): RestoreResult {
  const share = getShare(db, shareId);
  if (!share) return { kind: "missing" };
  if (share.status !== "ended" || share.ended_reason !== "removed") {
    return {
      kind: "not-removed",
      status: share.status,
      reason: share.ended_reason,
    };
  }
  const summary = readPreservedSummary(preserveDir);
  if (
    !summary ||
    summary.share_id !== shareId ||
    summary.ended_at === null ||
    summary.ended_at !== share.ended_at
  ) {
    return {
      kind: "no-preserved-copy",
      expected: path.join(preserveDir, SHARE_EXPORT_FILES.share),
    };
  }
  const stateFile = path.join(preserveDir, SHARE_EXPORT_FILES.state);
  const state = existsSync(stateFile)
    ? new Uint8Array(readFileSync(stateFile))
    : null;
  // Refuses a file that isn't a Yjs update before touching the database.
  if (state) Y.applyUpdate(new Y.Doc(), state);
  const name = shareDocumentName(shareId);
  db.transaction(() => {
    if (state) {
      db.prepare(
        `INSERT INTO "documents" ("name", "data") VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET data = excluded.data`,
      ).run(name, state);
    }
    db.prepare("DELETE FROM document_tombstones WHERE name = ?").run(name);
    db.prepare(
      `UPDATE shares SET status = 'committed', ended_reason = NULL,
         ended_at = NULL, last_edit_at = ?, size_bytes = ?
       WHERE share_id = ?`,
    ).run(nowMs, state?.byteLength ?? 0, shareId);
  })();
  const assets = assetsDir
    ? restoreShareAssets(db, shareId, preserveDir, assetsDir, nowMs, {
        blockedDir,
      })
    : { linked: 0, blocked: 0, skipped: 0 };
  if (keepCopyAt) {
    mkdirSync(path.dirname(keepCopyAt), { recursive: true, mode: 0o700 });
    renameSync(preserveDir, keepCopyAt);
  } else {
    rmSync(preserveDir, { recursive: true, force: true });
  }
  return {
    kind: "restored",
    assetsLinked: assets.linked,
    assetsBlocked: assets.blocked,
  };
}

export function dismissReport(
  db: Database,
  reportId: number,
  nowMs: number = Date.now(),
): boolean {
  return resolveShareReport(db, reportId, "dismissed", nowMs);
}
