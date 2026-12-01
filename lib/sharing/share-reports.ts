import type { Database } from "bun:sqlite";

import {
  SHARE_REPORT_REASON_CODES,
  type ShareReportReason,
} from "@/lib/sharing/share-report-reasons";

/**
 * The `share_reports` table (plan §6 "Abuse reporting", P4.2e). Created
 * with the `shares` table, so only when `HOCUS_SHARES` is not `off`.
 *
 * A row is the share id, one reason, an optional comment thread id and an
 * optional contact address. No IP address, no token, no free text. The
 * contact is cleared `SHARE_REPORT_CONTACT_DAYS` after the report.
 * `status` is `open` until the operator dismisses it or takes the share
 * down (`actioned`), through `share-admin`.
 */
export type ShareReportStatus = "open" | "dismissed" | "actioned";

export type ShareReportRow = {
  id: number;
  share_id: string;
  reason: ShareReportReason;
  thread_id: string | null;
  contact: string | null;
  created_at: number;
  status: ShareReportStatus;
  resolved_at: number | null;
};

export type NewShareReport = {
  shareId: string;
  reason: ShareReportReason;
  threadId: string | null;
  contact: string | null;
};

const REASONS_SQL = SHARE_REPORT_REASON_CODES.map((code) => `'${code}'`).join(
  ", ",
);

export function bootstrapShareReportsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS share_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      share_id TEXT NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN (${REASONS_SQL})),
      thread_id TEXT,
      contact TEXT,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'dismissed', 'actioned')),
      resolved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS share_reports_share
      ON share_reports (share_id, created_at);
    CREATE INDEX IF NOT EXISTS share_reports_status
      ON share_reports (status, created_at);
  `);
}

/** Open reports for one share: the per-share cap counts these. */
export function countOpenReports(db: Database, shareId: string): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM share_reports WHERE share_id = ? AND status = 'open'",
    )
    .get(shareId) as { count: number };
  return row.count;
}

export function insertShareReport(
  db: Database,
  report: NewShareReport,
  nowMs: number = Date.now(),
): number {
  const result = db
    .prepare(
      `INSERT INTO share_reports (share_id, reason, thread_id, contact, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(report.shareId, report.reason, report.threadId, report.contact, nowMs);
  return Number(result.lastInsertRowid);
}

export function getShareReport(
  db: Database,
  id: number,
): ShareReportRow | null {
  return (
    (db
      .prepare("SELECT * FROM share_reports WHERE id = ?")
      .get(id) as ShareReportRow | null) ?? null
  );
}

/** Newest first; open ones only unless `all`. */
export function listShareReports(
  db: Database,
  { all = false, limit = 100 }: { all?: boolean; limit?: number } = {},
): ShareReportRow[] {
  return db
    .prepare(
      `SELECT * FROM share_reports
       ${all ? "" : "WHERE status = 'open'"}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(limit) as ShareReportRow[];
}

export function reportsForShare(
  db: Database,
  shareId: string,
): ShareReportRow[] {
  return db
    .prepare(
      "SELECT * FROM share_reports WHERE share_id = ? ORDER BY created_at, id",
    )
    .all(shareId) as ShareReportRow[];
}

/** Marks one open report; false when it is missing or already resolved. */
export function resolveShareReport(
  db: Database,
  id: number,
  status: Exclude<ShareReportStatus, "open">,
  nowMs: number = Date.now(),
): boolean {
  return (
    db
      .prepare(
        `UPDATE share_reports SET status = ?, resolved_at = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(status, nowMs, id).changes > 0
  );
}

/** Marks every open report on a share `actioned` (after a takedown). */
export function actionShareReports(
  db: Database,
  shareId: string,
  nowMs: number = Date.now(),
): number {
  return db
    .prepare(
      `UPDATE share_reports SET status = 'actioned', resolved_at = ?
       WHERE share_id = ? AND status = 'open'`,
    )
    .run(nowMs, shareId).changes;
}

/** Clears contacts on reports made before `cutoffMs`; returns how many. */
export function clearOldReportContacts(db: Database, cutoffMs: number): number {
  return db
    .prepare(
      "UPDATE share_reports SET contact = NULL WHERE created_at < ? AND contact IS NOT NULL",
    )
    .run(cutoffMs).changes;
}
