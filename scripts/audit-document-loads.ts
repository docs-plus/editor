import { constants, Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";

import { stateLoads } from "../lib/hocus-persistence";

/**
 * Read-only audit: which stored documents no longer load (a state bricked
 * by a poisoned update before the guard refused them). Run it against a
 * copy of the production database and against the latest backup, then
 * restore any document listed from an older backup in `backups/`.
 *
 *   bun scripts/audit-document-loads.ts <path/to/copy.sqlite> [--json]
 *
 * The path is required, never `DB_PATH`: audit a copy (`sqlite3 db.sqlite
 * ".backup audit.sqlite"`, or a backup in `backups/`). The copy is opened
 * read-only and `immutable` with `query_only`, so the script never writes
 * and never creates a file; a file whose `-wal` holds unmerged pages is
 * refused. Exit codes: 0 every document loads, 2 some don't (listed), 1
 * the database could not be read.
 */

export type LoadAudit = { documents: number; unloadable: string[] };

/** Loads every row's state into a fresh document; reads only. */
export function auditDocumentLoads(db: Database): LoadAudit {
  const audit: LoadAudit = { documents: 0, unloadable: [] };
  const rows = db
    .query<{ name: string; data: Uint8Array }, []>(
      'SELECT name, data FROM "documents" ORDER BY name',
    )
    .iterate();
  for (const { name, data } of rows) {
    audit.documents += 1;
    if (!stateLoads(data)) audit.unloadable.push(name);
  }
  return audit;
}

/** A read-only, immutable SQLite URI for `path` (`%`, `?` and `#` escaped). */
function immutableUri(path: string): string {
  const escaped = path.replace(
    /[%?#]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `file:${escaped}?mode=ro&immutable=1`;
}

/** Opens a copy read-only; throws when it is missing or has a live WAL. */
export function openLoadAuditDatabase(path: string): Database {
  if (!existsSync(path)) throw new Error(`No database at ${path}`);
  const wal = `${path}-wal`;
  if (existsSync(wal) && statSync(wal).size > 0)
    throw new Error(
      `${wal} holds changes not yet in ${path}. Audit a copy instead: sqlite3 ${path} ".backup audit.sqlite"`,
    );
  // URI filenames need SQLITE_OPEN_URI: Linux builds of SQLite don't
  // accept them by default (macOS's does).
  const db = new Database(
    immutableUri(path),
    constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI,
  );
  db.exec("PRAGMA query_only = ON;");
  return db;
}

export const LOAD_AUDIT_USAGE =
  "Usage: bun scripts/audit-document-loads.ts <path/to/copy.sqlite> [--json]";

function runCli(): void {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const path = args.find((arg) => !arg.startsWith("--"));
  if (!path) {
    console.error(LOAD_AUDIT_USAGE);
    process.exitCode = 1;
    return;
  }
  let db: Database | undefined;
  try {
    db = openLoadAuditDatabase(path);
    const audit = auditDocumentLoads(db);
    if (json) console.log(JSON.stringify(audit, null, 2));
    else {
      console.log(
        `Load audit of ${path} (read-only): ${audit.documents} documents, ${audit.unloadable.length} don't load.`,
      );
      for (const name of audit.unloadable)
        console.log(`  ${JSON.stringify(name)}`);
    }
    process.exitCode = audit.unloadable.length > 0 ? 2 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}

if (import.meta.main) runCli();
