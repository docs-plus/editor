import { constants, Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";

import * as Y from "yjs";

import {
  ALLOWED_ROOTS,
  type DocumentKind,
  documentKindOf,
} from "../lib/security/doc-roots";

/**
 * Read-only audit of the roots stored documents hold (comments design §7.1,
 * D14). Run it against a copy of the production database before setting
 * `HOCUS_ROOT_ALLOWLIST=on`: once on, the server refuses writes to any root
 * a document's kind doesn't allow, so a root real documents use would lock
 * them. Stray roots stay in stored documents; only new writes are refused.
 *
 *   bun scripts/audit-doc-roots.ts <path/to/copy.sqlite> [--json] [--limit N]
 *
 * The path is required, never `DB_PATH`: audit a copy, never the live
 * file (`sqlite3 db.sqlite ".backup audit.sqlite"`, or one of the purge's
 * `VACUUM INTO` backups in `backups/`). The copy is opened read-only
 * and `immutable` (no locks, no `-shm`, no WAL checkpoint, so even a plain
 * `cp` of a WAL-mode file opens) with `query_only`: the script never writes
 * and never creates a file. A file with a non-empty `-wal` beside it is
 * refused, since `immutable` would skip the log's pages. Exit codes: 0 every
 * root is allowed, 2 some document holds a root outside its kind's
 * allowlist, 1 the database could not be read.
 */

export type RootTally = {
  /** Documents holding the root (possibly with only deleted content). */
  documents: number;
  /** Documents where it holds live top-level entries. */
  live: number;
};

export type OutsideRoot = RootTally & {
  kind: DocumentKind;
  root: string;
  /** Up to `limit` document names, for a closer look. */
  examples: string[];
};

export type RootAudit = {
  documents: number;
  /** Rows whose state doesn't decode as a Yjs update. */
  unreadable: string[];
  kinds: Record<
    DocumentKind,
    { documents: number; roots: Record<string, RootTally> }
  >;
  /** Roots outside the allowlist: the writes `on` would refuse. */
  outside: OutsideRoot[];
};

const MAX_LOGGED_NAME = 64;

/** Does a root type hold any live entry at its top level? */
function hasLiveEntries(
  type: Pick<Y.AbstractType<unknown>, "_start" | "_map">,
): boolean {
  for (let item = type._start; item !== null; item = item.right)
    if (!item.deleted) return true;
  for (const item of type._map.values()) if (!item.deleted) return true;
  return false;
}

/** The roots of one stored state, or null when it doesn't decode. */
function rootsOf(state: Uint8Array): Map<string, boolean> | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const roots = new Map<string, boolean>();
    for (const [name, type] of doc.share) roots.set(name, hasLiveEntries(type));
    return roots;
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

/** Audits every row of the `documents` table; reads only. */
export function auditDocumentRoots(db: Database, limit = 20): RootAudit {
  // Root names are stored bytes: a null prototype keeps `__proto__` a key.
  const empty = () => ({
    documents: 0,
    roots: Object.create(null) as Record<string, RootTally>,
  });
  const audit: RootAudit = {
    documents: 0,
    unreadable: [],
    kinds: {
      sandbox: empty(),
      playground: empty(),
      tabs: empty(),
      share: empty(),
    },
    outside: [],
  };
  const outside = new Map<string, OutsideRoot>();
  const rows = db
    .query<{ name: string; data: Uint8Array }, []>(
      'SELECT name, data FROM "documents" ORDER BY name',
    )
    .iterate();
  for (const { name, data } of rows) {
    audit.documents += 1;
    const shown = name.slice(0, MAX_LOGGED_NAME);
    const roots = rootsOf(data);
    if (roots === null) {
      if (audit.unreadable.length < limit) audit.unreadable.push(shown);
      continue;
    }
    // Isolated tab lists are tab lists wherever they turn up.
    const kind = documentKindOf(name, true);
    const tally = audit.kinds[kind];
    tally.documents += 1;
    for (const [root, live] of roots) {
      const counted = tally.roots[root] ?? { documents: 0, live: 0 };
      tally.roots[root] = counted;
      counted.documents += 1;
      if (live) counted.live += 1;
      if (ALLOWED_ROOTS[kind].has(root)) continue;
      const key = `${kind}\0${root}`;
      let stray = outside.get(key);
      if (!stray) {
        stray = { kind, root, documents: 0, live: 0, examples: [] };
        outside.set(key, stray);
      }
      stray.documents += 1;
      if (live) stray.live += 1;
      if (stray.examples.length < limit) stray.examples.push(shown);
    }
  }
  audit.outside = [...outside.values()];
  return audit;
}

/** Root names are user-controlled bytes: show them escaped. */
const quote = (value: string) => JSON.stringify(value);

export function formatAudit(path: string, audit: RootAudit): string {
  const lines = [
    `Root audit of ${path} (read-only): ${audit.documents} documents, ${audit.unreadable.length} unreadable.`,
    "",
  ];
  for (const [kind, { documents, roots }] of Object.entries(audit.kinds)) {
    const allowed = [...ALLOWED_ROOTS[kind as DocumentKind]].join(", ");
    lines.push(`${kind}: ${documents} documents (allowed: ${allowed})`);
    for (const [root, { documents: count, live }] of Object.entries(roots))
      lines.push(
        `  ${quote(root)}: ${count} documents, ${live} with live entries`,
      );
  }
  if (audit.unreadable.length > 0)
    lines.push("", `Unreadable: ${audit.unreadable.map(quote).join(", ")}`);
  lines.push("");
  if (audit.outside.length === 0) {
    lines.push("Every stored root is allowed for its document kind.");
    return lines.join("\n");
  }
  lines.push(
    "Roots outside the allowlist (writes to them are refused with HOCUS_ROOT_ALLOWLIST=on):",
  );
  for (const { kind, root, documents, live, examples } of audit.outside)
    lines.push(
      `  ${kind} ${quote(root)}: ${documents} documents, ${live} with live entries; e.g. ${examples.map(quote).join(", ")}`,
    );
  return lines.join("\n");
}

export const AUDIT_USAGE =
  "Usage: bun scripts/audit-doc-roots.ts <path/to/copy.sqlite> [--json] [--limit N]";

/** The CLI's arguments; the database path is required (never `DB_PATH`). */
export function parseAuditArgs(argv: string[]): {
  path: string | null;
  json: boolean;
  limit: number;
} {
  let path: string | null = null;
  let json = false;
  let limit = 20;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--json") json = true;
    else if (arg === "--limit")
      limit = Math.max(1, Number(argv[++index]) || 20);
    else path = arg;
  }
  return { path, json, limit };
}

/** A read-only, immutable SQLite URI for `path` (`%`, `?` and `#` escaped). */
function immutableUri(path: string): string {
  const escaped = path.replace(
    /[%?#]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `file:${escaped}?mode=ro&immutable=1`;
}

/**
 * Opens a copy for the audit: read-only, `immutable` and `query_only`.
 * Throws when `path` is missing, or when a non-empty `-wal` beside it holds
 * pages `immutable` would skip.
 */
export function openAuditDatabase(path: string): Database {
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

function runCli(): void {
  const { path, json, limit } = parseAuditArgs(process.argv.slice(2));
  if (!path) {
    console.error(AUDIT_USAGE);
    console.error(
      'Audit a copy, never the live database: sqlite3 db.sqlite ".backup audit.sqlite"',
    );
    process.exitCode = 1;
    return;
  }
  let db: Database | undefined;
  try {
    db = openAuditDatabase(path);
    const audit = auditDocumentRoots(db, limit);
    console.log(
      json ? JSON.stringify(audit, null, 2) : formatAudit(path, audit),
    );
    process.exitCode = audit.outside.length > 0 ? 2 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}

if (import.meta.main) runCli();
