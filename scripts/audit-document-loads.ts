import { constants, Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";

import * as Y from "yjs";

import {
  DOCUMENT_FRAGMENT,
  SchemaMismatchError,
  yDocToProseMirror,
} from "../lib/headless/headless-schema";
import { stateLoads } from "../lib/hocus-persistence";
import { documentKindOf } from "../lib/security/doc-roots";
import { isNonElementContent } from "../lib/security/editor-root-sweep";

/**
 * Read-only audit: which stored documents no longer load (a state bricked
 * by a poisoned update before the guard refused them), and which editor
 * documents load but don't convert to ProseMirror, so the editor can't open
 * them (loose text in the editor fragment, stored from an update that
 * overlapped a pending struct before the guard refused those). Run it
 * against a copy of the production database and against the latest backup.
 * Hocus's load sweep deletes loose top-level content when the document next
 * loads (`looseRootItems`); restore anything else listed from an older
 * backup in `backups/`.
 *
 *   bun scripts/audit-document-loads.ts <path/to/copy.sqlite> [--json]
 *
 * The path is required, never `DB_PATH`: audit a copy (`sqlite3 db.sqlite
 * ".backup audit.sqlite"`, or a backup in `backups/`). The copy is opened
 * read-only and `immutable` with `query_only`, so the script never writes
 * and never creates a file; a file whose `-wal` holds unmerged pages is
 * refused. Exit codes: 0 every document loads and opens, 2 some don't
 * (listed), 1 the database could not be read.
 */

export type UnopenableDocument = {
  name: string;
  /** The conversion's error, cut short. */
  error: string;
  /** Top-level non-element items: Hocus's load sweep deletes these. */
  looseRootItems: number;
};

export type LoadAudit = {
  documents: number;
  unloadable: string[];
  /** Editor documents whose content doesn't convert to ProseMirror. */
  unopenable: UnopenableDocument[];
  /**
   * Editor documents the strict headless conversion rejects for names or
   * structure outside the current schema (other builds, legacy marks).
   * Counted, not listed: the editor's own conversion drops what it doesn't
   * know instead of throwing.
   */
  schemaMismatches: number;
};

const MAX_ERROR_LENGTH = 120;

/** How the editor's fragment of a loaded state converts. */
function conversionProblem(
  data: Uint8Array,
): "mismatch" | Omit<UnopenableDocument, "name"> | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, data);
    if (!doc.share.has(DOCUMENT_FRAGMENT)) return null;
    yDocToProseMirror(doc);
    return null;
  } catch (error) {
    if (error instanceof SchemaMismatchError) return "mismatch";
    let looseRootItems = 0;
    try {
      const fragment = doc.getXmlFragment(DOCUMENT_FRAGMENT);
      for (let item = fragment._start; item !== null; item = item.right)
        if (!item.deleted && isNonElementContent(item)) looseRootItems += 1;
    } catch {
      // The root is another type: nothing to count.
    }
    const message = error instanceof Error ? error.message : String(error);
    return { error: message.slice(0, MAX_ERROR_LENGTH), looseRootItems };
  } finally {
    doc.destroy();
  }
}

/**
 * Loads every row's state into a fresh document, and converts the editor
 * documents' content as the editor would; reads only.
 */
export function auditDocumentLoads(db: Database): LoadAudit {
  const audit: LoadAudit = {
    documents: 0,
    unloadable: [],
    unopenable: [],
    schemaMismatches: 0,
  };
  const rows = db
    .query<{ name: string; data: Uint8Array }, []>(
      'SELECT name, data FROM "documents" ORDER BY name',
    )
    .iterate();
  for (const { name, data } of rows) {
    audit.documents += 1;
    if (!stateLoads(data)) {
      audit.unloadable.push(name);
      continue;
    }
    if (documentKindOf(name, true) === "tabs") continue;
    const problem = conversionProblem(data);
    if (problem === "mismatch") audit.schemaMismatches += 1;
    else if (problem) audit.unopenable.push({ name, ...problem });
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
        `Load audit of ${path} (read-only): ${audit.documents} documents, ${audit.unloadable.length} don't load, ${audit.unopenable.length} don't open in the editor, ${audit.schemaMismatches} outside the current schema.`,
      );
      for (const name of audit.unloadable)
        console.log(`  doesn't load: ${JSON.stringify(name)}`);
      for (const { name, error, looseRootItems } of audit.unopenable)
        console.log(
          `  doesn't open: ${JSON.stringify(name)} (${looseRootItems} loose top-level items, deleted at its next load; ${JSON.stringify(error)})`,
        );
    }
    process.exitCode =
      audit.unloadable.length + audit.unopenable.length > 0 ? 2 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}

if (import.meta.main) runCli();
