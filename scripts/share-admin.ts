import type { Database } from "bun:sqlite";
import path from "node:path";
import { parseArgs } from "node:util";

import { ID_PATTERN } from "../lib/comments/model";
import { logAbuseEvent } from "../lib/security/abuse-log";
import {
  dismissReport,
  exportDir,
  exportShare,
  inspectShare,
  listReports,
  prepareShareAdmin,
  quarantineDir,
  quarantineRoot,
  restoredCopyDir,
  restoreShare,
  takeDownShare,
} from "../lib/sharing/share-admin";
import {
  BLOCKED_FOLDER,
  blockAssetEverywhere,
  copyShareAssetFiles,
  listShareAssets,
} from "../lib/sharing/share-admin-assets";
import { HASH_PREFIX } from "../lib/sharing/share-assets";
import {
  adminConnectionFromEnv,
  callAdmin,
  commentPath,
  listShareComments,
} from "../lib/sharing/share-comments-admin";
import { isShareId } from "../lib/sharing/share-name";
import { getSqliteDbPath } from "../lib/sqlite-db-path";
import { openSqlite } from "../lib/sqlite-open";

/**
 * Operator tool for shares (plan §6 "Operator tool", P4.2e). Runs on the
 * server, next to Hocus, against the same `DB_PATH`:
 *
 *   bun scripts/share-admin.ts list-reports [--all] [--limit N] [--json]
 *   bun scripts/share-admin.ts inspect <share-id> [--json]
 *   bun scripts/share-admin.ts export <share-id> [--out DIR]
 *   bun scripts/share-admin.ts end <share-id> --reason removed [--preserve]
 *   bun scripts/share-admin.ts restore <share-id>
 *   bun scripts/share-admin.ts dismiss <report-id>
 *   bun scripts/share-admin.ts comments <share-id> [--json]
 *   bun scripts/share-admin.ts delete-comment <share-id> <thread-id>
 *   bun scripts/share-admin.ts ping
 *   bun scripts/share-admin.ts assets <share-id> [--out DIR] [--json]
 *   bun scripts/share-admin.ts block-asset <hex> --reason TEXT
 *
 * Images (S-A2) live in `<dirname DB_PATH>/assets/`; `export`, `end
 * --preserve` and `restore` carry them along.
 *
 * See docs/operations/share-takedown-runbook.md.
 */
export const SHARE_ADMIN_USAGE = `Usage: bun scripts/share-admin.ts <command>

  list-reports [--all] [--limit N] [--json]   open reports, newest first
  inspect <share-id> [--json]                 the share, its reports and its text
  export <share-id> [--out DIR]               write evidence (default: exports/ next to DB_PATH)
  end <share-id> --reason removed [--preserve]
                                              take a share down; --preserve keeps a copy in quarantine/
  restore <share-id>                          undo a takedown from its quarantine copy
  dismiss <report-id>                         close a report without action
  comments <share-id> [--json]                threads: authors, times, first 80 characters
  delete-comment <share-id> <thread-id>       delete one thread through the running Hocus
  ping                                        check Hocus answers on its operator socket
                                              (both need HOCUS_ADMIN_SOCKET and
                                              HOCUS_ADMIN_TOKEN_FILE)
  assets <share-id> [--out DIR] [--json]      a share's images; --out writes the files for review
  block-asset <hex> --reason TEXT             block an image everywhere and delete its bytes
`;

/** A block reason: short, one line, printable. */
const BLOCK_REASON_MAX = 200;

/**
 * Document text and reports are written by strangers: control characters
 * (terminal escapes) and bidirectional overrides are replaced before they
 * reach the operator's terminal.
 */
export function terminalSafe(text: string): string {
  return text.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: replacing them is the point
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    "\ufffd",
  );
}

/**
 * One line of stranger-written text: also shows newlines and tabs as
 * `\\n` and `\\t`, so document text can't fake the tool's own output.
 */
export function oneLine(text: string): string {
  return terminalSafe(text).replace(/\n/g, "\\n").replace(/\t/g, "\\t");
}

function blockedFileNote(result: {
  fileDeleted: boolean;
  evidence: string | null;
  copyError: string | null;
}): string {
  if (result.fileDeleted) return "its file was deleted";
  if (result.copyError) return "its file stays until the evidence copy works";
  if (result.evidence) return "its file was deleted before";
  return "no file was on disk";
}

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : "-");

type Output = { out: (line: string) => void; err: (line: string) => void };

/** Runs one command; returns the exit code. */
export function runShareAdmin(
  db: Database,
  argv: string[],
  baseDir: string,
  io: Output = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
  nowMs: number = Date.now(),
): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      limit: { type: "string" },
      out: { type: "string" },
      reason: { type: "string" },
      preserve: { type: "boolean", default: false },
    },
  });
  const [command, target] = positionals;
  const assetsDir = path.join(baseDir, "assets");
  const print = (line: string) => io.out(terminalSafe(line));
  const shareId = target ?? "";
  const needShare = () => {
    if (isShareId(shareId)) return true;
    io.err(`Not a share id: ${JSON.stringify(terminalSafe(shareId))}`);
    return false;
  };
  if (!prepareShareAdmin(db)) {
    io.err("Sharing has never been on for this database (no shares table).");
    return 1;
  }

  switch (command) {
    case "list-reports": {
      const limit = Number.parseInt(values.limit ?? "100", 10);
      const reports = listReports(db, {
        all: values.all,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
      });
      if (values.json) {
        print(JSON.stringify(reports, null, 2));
        return 0;
      }
      if (reports.length === 0) print("No open reports.");
      for (const report of reports) {
        print(
          [
            `#${report.id}`,
            iso(report.created_at),
            report.share_id,
            `share=${report.share_status}`,
            `reason=${report.reason}`,
            `status=${report.status}`,
            report.thread_id ? `thread=${report.thread_id}` : "",
            report.contact ? `contact=${report.contact}` : "",
          ]
            .filter(Boolean)
            .join("  "),
        );
      }
      return 0;
    }
    case "inspect": {
      if (!needShare()) return 2;
      const inspection = inspectShare(db, shareId);
      if (!inspection) {
        io.err("No such share.");
        return 1;
      }
      if (values.json) {
        print(JSON.stringify(inspection, null, 2));
        return 0;
      }
      const { share, reports, document } = inspection;
      print(`Share ${share.share_id}`);
      print(
        `  status ${share.status}${share.ended_reason ? ` (${share.ended_reason})` : ""}${share.view_only ? ", view-only" : ""}`,
      );
      print(
        `  created ${iso(share.created_at)}, last edit ${iso(share.last_edit_at)}, ended ${iso(share.ended_at)}`,
      );
      print(`  size ${share.size_bytes} bytes, schema ${share.schema}`);
      print(`Reports (${reports.length}):`);
      for (const report of reports) {
        print(
          `  #${report.id} ${iso(report.created_at)} ${report.reason} ${report.status}${report.thread_id ? ` thread=${report.thread_id}` : ""}`,
        );
      }
      if (!document) {
        print("No stored document.");
        return 0;
      }
      print(`Document (${document.bytes} bytes):`);
      for (const line of document.lines) print(`  ${oneLine(line)}`);
      if (document.images.length > 0) {
        print(`Images (${document.images.length}):`);
        for (const image of document.images) print(`  ${oneLine(image)}`);
      }
      return 0;
    }
    case "export": {
      if (!needShare()) return 2;
      const dir = values.out
        ? path.resolve(values.out)
        : exportDir(baseDir, shareId, new Date(nowMs));
      const written = exportShare(db, shareId, dir, assetsDir);
      if (!written) {
        io.err("No such share.");
        return 1;
      }
      logAbuseEvent("share_exported_by_operator", { share_id: shareId });
      print(`Exported to ${written}`);
      return 0;
    }
    case "end": {
      if (!needShare()) return 2;
      if (values.reason !== "removed") {
        io.err(
          "end needs --reason removed (the only reason an operator sets).",
        );
        return 2;
      }
      const result = takeDownShare(
        db,
        shareId,
        {
          quarantineDir: quarantineDir(baseDir, shareId),
          preserve: values.preserve,
          assetsDir,
        },
        nowMs,
      );
      if (result.kind === "missing") {
        io.err("No such share.");
        return 1;
      }
      if (result.kind === "already-ended") {
        print(
          `Already ended (${result.reason ?? "unknown"}); ${result.reportsActioned} open report(s) marked actioned.`,
        );
        return 0;
      }
      logAbuseEvent("share_removed_by_operator", {
        share_id: shareId,
        preserved: result.preservedAt !== null,
      });
      print(
        `Removed. ${result.reportsActioned} report(s) marked actioned, ${result.assetsDeleted} image file(s) deleted. Live connections close within a few seconds.`,
      );
      if (result.preservedAt) print(`Evidence kept in ${result.preservedAt}`);
      return 0;
    }
    case "restore": {
      if (!needShare()) return 2;
      const result = restoreShare(
        db,
        shareId,
        quarantineDir(baseDir, shareId),
        {
          assetsDir,
          blockedDir: path.join(quarantineRoot(baseDir), BLOCKED_FOLDER),
          keepCopyAt: restoredCopyDir(baseDir, shareId, new Date(nowMs)),
          nowMs,
        },
      );
      switch (result.kind) {
        case "restored":
          logAbuseEvent("share_restored_by_operator", { share_id: shareId });
          print(
            `Restored with ${result.assetsLinked} image(s)${result.assetsBlocked ? ` (${result.assetsBlocked} blocked image(s) still shown as removed)` : ""}. Its links work again.`,
          );
          return 0;
        case "missing":
          io.err("No such share.");
          return 1;
        case "not-removed":
          io.err(
            `Only a share taken down with end --reason removed can be restored (this one is ${result.status}${result.reason ? `, ${result.reason}` : ""}).`,
          );
          return 1;
        case "no-preserved-copy":
          io.err(
            `No preserved copy for this takedown at ${result.expected}: only the latest takedown, made with --preserve, can be restored, once.`,
          );
          return 1;
      }
      return 1;
    }
    case "dismiss": {
      const id = Number.parseInt(target ?? "", 10);
      if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== target) {
        io.err("dismiss needs a report id (a number from list-reports).");
        return 2;
      }
      if (!dismissReport(db, id, nowMs)) {
        io.err("No open report with that id.");
        return 1;
      }
      print(`Report #${id} dismissed.`);
      return 0;
    }
    case "comments": {
      if (!needShare()) return 2;
      const listing = listShareComments(db, shareId);
      if (!listing) {
        io.err("No stored document for that share.");
        return 1;
      }
      if (values.json) {
        print(JSON.stringify(listing, null, 2));
        return 0;
      }
      print(
        `Threads (${listing.threads.length})${listing.orphans ? `, ${listing.orphans} orphaned key(s)` : ""}:`,
      );
      for (const thread of listing.threads) {
        const flags = [
          thread.resolved ? "resolved" : "open",
          thread.detached ? "detached" : "",
        ]
          .filter(Boolean)
          .join(", ");
        // Every field is stranger-written: one line each, so a newline in
        // a name or quote can't fake the tool's own output.
        const who = ({ name, id }: { name: string; id: string }) =>
          `${oneLine(name)} (${oneLine(id)})`;
        print(
          `  ${oneLine(thread.tid)}  ${iso(thread.created)}  ${who(thread.author)}  ${flags}`,
        );
        print(`    on "${oneLine(thread.quote)}"`);
        for (const message of thread.messages)
          print(
            `    ${iso(message.created)}  ${who(message.author)}: ${message.deleted ? "(deleted)" : oneLine(message.preview)}${message.edited ? "  (edited)" : ""}`,
          );
      }
      return 0;
    }
    case "assets": {
      if (!needShare()) return 2;
      const listing = listShareAssets(db, shareId, assetsDir);
      if (values.json) {
        print(JSON.stringify(listing, null, 2));
      } else {
        if (listing.length === 0) print("No images.");
        for (const asset of listing) {
          print(
            [
              asset.hash,
              asset.mime ?? "unknown",
              `${asset.size} bytes`,
              asset.width && asset.height
                ? `${asset.width}×${asset.height}`
                : "",
              iso(asset.uploaded_at),
              asset.blocked ? "BLOCKED" : "",
              asset.on_disk ? "" : "no file",
            ]
              .filter(Boolean)
              .join("  "),
          );
        }
      }
      if (values.out) {
        // Whether and how reported images may be viewed is a legal
        // question (image store Q3): the files are written only on request.
        const dir = path.resolve(values.out);
        const copied = copyShareAssetFiles(db, shareId, assetsDir, dir);
        logAbuseEvent("share_assets_exported_by_operator", {
          share_id: shareId,
          files: copied,
        });
        print(`Wrote ${copied} file(s) to ${path.join(dir, "assets")}`);
      }
      return 0;
    }
    case "block-asset": {
      const hex = (target ?? "").toLowerCase();
      const reason = values.reason?.trim() ?? "";
      if (
        !reason ||
        reason.length > BLOCK_REASON_MAX ||
        /[\n\t]/.test(reason) ||
        reason !== terminalSafe(reason)
      ) {
        io.err(
          `block-asset needs --reason: one line of at most ${BLOCK_REASON_MAX} characters.`,
        );
        return 2;
      }
      const result = blockAssetEverywhere(
        db,
        hex,
        reason,
        { assetsDir, quarantineRoot: quarantineRoot(baseDir) },
        nowMs,
      );
      if (result.kind === "invalid") {
        io.err("block-asset needs a 64-character hex SHA-256 (from assets).");
        return 2;
      }
      if (result.kind === "no-asset-tables") {
        io.err("This database has no share images.");
        return 1;
      }
      // The full hash of a reported image is evidence: logs keep a prefix.
      logAbuseEvent("share_asset_blocked_by_operator", {
        hash: hex.slice(0, HASH_PREFIX),
        shares: result.shares,
        evidence_copy_failed: result.copyError !== null,
      });
      print(
        `Blocked. ${result.shares} share(s) now show it as removed; ${blockedFileNote(result)}. Uploads of these bytes are refused (451).`,
      );
      if (result.evidence) print(`Evidence kept in ${result.evidence}`);
      if (result.evidenceMissing) {
        io.err(
          "Warning: neither the file nor an evidence copy in quarantine/blocked/ exists. The hash is blocked, but nothing of the image is kept (it was never stored here, or an earlier evidence copy failed and the file was deleted since).",
        );
        return 1;
      }
      if (result.copyError) {
        io.err(
          `The evidence copy failed (${terminalSafe(result.copyError)}): the file is kept on disk but never served. Fix the quarantine folder and run block-asset again to finish.`,
        );
        return 1;
      }
      return 0;
    }
    default:
      io.err(SHARE_ADMIN_USAGE);
      return 2;
  }
}

/**
 * `delete-comment` and `ping`: the commands that talk to the running Hocus
 * (over its operator socket) instead of the database, so open clients
 * receive the deletion. The socket must be ours, in a private directory,
 * before the token is sent. Returns the exit code.
 */
export async function runAdminCommand(
  argv: string[],
  env: Record<string, string | undefined>,
  io: Output = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "delete-comment") {
    const [shareId = "", tid = ""] = args;
    if (args.length !== 2 || !isShareId(shareId) || !ID_PATTERN.test(tid)) {
      io.err(
        "delete-comment takes exactly a share id and a thread id (from comments).",
      );
      return 2;
    }
  } else if (command !== "ping" || args.length > 0) {
    io.err(SHARE_ADMIN_USAGE);
    return 2;
  }
  let connection: ReturnType<typeof adminConnectionFromEnv>;
  try {
    connection = adminConnectionFromEnv(env);
  } catch (error) {
    io.err(`${command} ${(error as Error).message}.`);
    return 2;
  }
  let outcome: Awaited<ReturnType<typeof callAdmin>>;
  try {
    outcome =
      command === "ping"
        ? await callAdmin(connection, "GET", "/ping")
        : await callAdmin(connection, "DELETE", commentPath(args[0], args[1]));
  } catch (error) {
    io.err(
      `Could not use the Hocus socket at ${connection.socket}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  if (!outcome.ok) {
    io.err(
      `${command === "ping" ? "Ping failed" : "Not deleted"} (${outcome.status} ${outcome.error}).`,
    );
    return 1;
  }
  io.out(
    command === "ping"
      ? `Hocus answered on ${connection.socket}.`
      : `Deleted thread ${args[1]}: ${Number(outcome.body.removed ?? 0)} key(s). Open clients receive it now; the stored state no longer has it.`,
  );
  return 0;
}

function runCli(): void {
  const db = openSqlite({ busyTimeoutMs: 10_000 });
  try {
    process.exitCode = runShareAdmin(
      db,
      process.argv.slice(2),
      path.dirname(path.resolve(getSqliteDbPath())),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(SHARE_ADMIN_USAGE);
    process.exitCode = 2;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  if (["delete-comment", "ping"].includes(process.argv[2] ?? ""))
    void runAdminCommand(process.argv.slice(2), process.env).then((code) => {
      process.exitCode = code;
    });
  else runCli();
}
