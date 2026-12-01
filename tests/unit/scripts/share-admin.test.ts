/**
 * P4.2e: the `share-admin` operator tool. Lists and dismisses reports,
 * inspects and exports a share (no token hashes, terminal-safe text),
 * takes a share down (optionally preserving evidence) and restores only a
 * preserved takedown.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import { isTombstoned } from "@/lib/security/activity-store";
import {
  digestDocument,
  quarantineDir,
  takeDownShare,
} from "@/lib/sharing/share-admin";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  insertShareReport,
  reportsForShare,
} from "@/lib/sharing/share-reports";
import { getShare } from "@/lib/sharing/share-store";
import { runShareAdmin, terminalSafe } from "@/scripts/share-admin";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

let db: Database;
let baseDir: string;
let out: string[];
let err: string[];

function run(...argv: string[]): number {
  return runShareAdmin(db, argv, baseDir, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
}

function storeDocument(shareId: string, lines: string[], src?: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  for (const text of lines) {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    fragment.push([paragraph]);
  }
  if (src) {
    const image = new Y.XmlElement("image");
    image.setAttribute("src", src);
    fragment.push([image]);
  }
  const state = Y.encodeStateAsUpdate(doc);
  db.prepare('INSERT INTO "documents" ("name", "data") VALUES (?, ?)').run(
    shareDocumentName(shareId),
    state,
  );
  return state;
}

beforeEach(() => {
  db = createShareDb();
  baseDir = mkdtempSync(path.join(tmpdir(), "share-admin-"));
  out = [];
  err = [];
});

afterEach(() => {
  db.close();
  rmSync(baseDir, { recursive: true, force: true });
});

describe("share-admin", () => {
  it("lists open reports and dismisses one", () => {
    const { shareId } = seedShare(db);
    const id = insertShareReport(db, {
      shareId,
      reason: "spam",
      threadId: null,
      contact: "r@example.test",
    });
    expect(run("list-reports")).toBe(0);
    expect(out.join("\n")).toContain(`#${id}`);
    expect(out.join("\n")).toContain("reason=spam");
    expect(out.join("\n")).toContain("share=pending");

    out = [];
    expect(run("list-reports", "--json")).toBe(0);
    expect(JSON.parse(out.join("\n"))[0]).toMatchObject({
      id,
      share_id: shareId,
    });

    expect(run("dismiss", String(id))).toBe(0);
    expect(run("dismiss", String(id))).toBe(1);
    expect(run("dismiss", "1; DROP TABLE shares")).toBe(2);
    out = [];
    run("list-reports");
    expect(out).toEqual(["No open reports."]);
  });

  it("inspects a share without its hashes, and neutralises terminal escapes", () => {
    const { shareId } = seedShare(db);
    storeDocument(
      shareId,
      ["Title", "evil \u001b]0;pwned\u0007 text \u202e reversed"],
      `data:image/png;base64,${"A".repeat(500)}`,
    );
    expect(run("inspect", shareId)).toBe(0);
    const printed = out.join("\n");
    expect(printed).toContain("Title");
    expect(printed).toContain("data:image/png (");
    expect(printed).not.toContain("\u001b");
    expect(printed).not.toContain("\u202e");
    expect(printed).not.toContain("AAAAAAAAAA");

    out = [];
    expect(run("inspect", shareId, "--json")).toBe(0);
    const json = JSON.parse(out.join("\n"));
    expect(json.share).not.toHaveProperty("edit_hash");
    expect(json.share).not.toHaveProperty("owner_hash");
    expect(json.share).not.toHaveProperty("created_ip_hash");
    expect(json.document.lines[0]).toBe("Title");
  });

  it("refuses ids that aren't share ids and unknown commands", () => {
    expect(run("inspect", "../../etc/passwd")).toBe(2);
    expect(run("end", "nope", "--reason", "removed")).toBe(2);
    expect(run("frobnicate")).toBe(2);
    expect(() => run("list-reports", "--bogus")).toThrow();
  });

  it("exports evidence to a private folder", () => {
    const { shareId } = seedShare(db);
    const state = storeDocument(shareId, ["Hello"]);
    const target = path.join(baseDir, "evidence");
    expect(run("export", shareId, "--out", target)).toBe(0);
    expect(
      Buffer.from(readFileSync(path.join(target, "document.ystate"))).equals(
        Buffer.from(state),
      ),
    ).toBe(true);
    expect(readFileSync(path.join(target, "document.txt"), "utf8")).toContain(
      "Hello",
    );
    const share = JSON.parse(
      readFileSync(path.join(target, "share.json"), "utf8"),
    );
    expect(share.share_id).toBe(shareId);
    expect(share).not.toHaveProperty("view_hash");
    expect(statSync(target).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(target, "share.json")).mode & 0o777).toBe(0o600);
  });

  it("takes a share down, actioning its reports; restore needs a preserved copy", () => {
    const { shareId } = seedShare(db);
    storeDocument(shareId, ["Bad"]);
    insertShareReport(db, {
      shareId,
      reason: "illegal",
      threadId: null,
      contact: null,
    });
    expect(run("end", shareId)).toBe(2);
    expect(run("end", shareId, "--reason", "sharing_stopped")).toBe(2);
    expect(run("end", shareId, "--reason", "removed")).toBe(0);
    expect(getShare(db, shareId)).toMatchObject({
      status: "ended",
      ended_reason: "removed",
    });
    expect(isTombstoned(db, shareDocumentName(shareId))).toBe(true);
    expect(reportsForShare(db, shareId)[0].status).toBe("actioned");
    expect(run("restore", shareId)).toBe(1);
    expect(err.at(-1)).toContain("--preserve");
    // Ending again is harmless.
    expect(run("end", shareId, "--reason", "removed")).toBe(0);
  });

  it("restores a preserved takedown with its document and tokens", () => {
    const { shareId } = seedShare(db);
    const state = storeDocument(shareId, ["Fine after all"]);
    const before = getShare(db, shareId);
    expect(run("end", shareId, "--reason", "removed", "--preserve")).toBe(0);
    const kept = quarantineDir(baseDir, shareId);
    expect(existsSync(path.join(kept, "document.ystate"))).toBe(true);
    expect(statSync(kept).mode & 0o777).toBe(0o700);

    expect(run("restore", shareId)).toBe(0);
    const after = getShare(db, shareId);
    expect(after).toMatchObject({
      status: "committed",
      ended_reason: null,
      ended_at: null,
    });
    expect(after?.edit_hash).toEqual(before?.edit_hash);
    expect(isTombstoned(db, shareDocumentName(shareId))).toBe(false);
    const row = db
      .prepare('SELECT data FROM "documents" WHERE name = ?')
      .get(shareDocumentName(shareId)) as { data: Uint8Array };
    expect(digestDocument(row.data).lines).toEqual(["Fine after all"]);
    expect(Buffer.from(row.data).equals(Buffer.from(state))).toBe(true);
  });

  it("never restores a share removed for good from an earlier preserved copy", () => {
    const { shareId } = seedShare(db);
    storeDocument(shareId, ["Old text"]);
    const kept = quarantineDir(baseDir, shareId);
    expect(run("end", shareId, "--reason", "removed", "--preserve")).toBe(0);
    expect(run("restore", shareId)).toBe(0);
    // A restore uses its copy once, and keeps it as a record in exports/.
    expect(existsSync(kept)).toBe(false);
    const records = readdirSync(path.join(baseDir, "exports"));
    expect(records).toHaveLength(1);
    expect(records[0].startsWith(`${shareId}-restored-`)).toBe(true);
    expect(
      existsSync(path.join(baseDir, "exports", records[0], "share.json")),
    ).toBe(true);
    db.prepare('UPDATE "documents" SET data = ? WHERE name = ?').run(
      Y.encodeStateAsUpdate(new Y.Doc()),
      shareDocumentName(shareId),
    );
    expect(run("end", shareId, "--reason", "removed")).toBe(0);
    expect(run("restore", shareId)).toBe(1);
    expect(err.at(-1)).toContain("No preserved copy for this takedown");
    expect(getShare(db, shareId)).toMatchObject({
      status: "ended",
      ended_reason: "removed",
    });
  });

  it("deletes an older copy when a takedown doesn't preserve", () => {
    const { shareId } = seedShare(db);
    const kept = quarantineDir(baseDir, shareId);
    expect(run("end", shareId, "--reason", "removed", "--preserve")).toBe(0);
    expect(existsSync(kept)).toBe(true);
    // Reopened by hand (not through restore), then removed for good.
    db.prepare(
      "UPDATE shares SET status = 'committed', ended_reason = NULL, ended_at = NULL WHERE share_id = ?",
    ).run(shareId);
    expect(run("end", shareId, "--reason", "removed")).toBe(0);
    expect(existsSync(kept)).toBe(false);
  });

  it("writes the takedown's ended_at into the copy before the share ends", () => {
    const { shareId } = seedShare(db);
    const kept = quarantineDir(baseDir, shareId);
    const result = takeDownShare(
      db,
      shareId,
      { quarantineDir: kept, preserve: true },
      1_234_567,
    );
    expect(result.kind).toBe("ended");
    const summary = JSON.parse(
      readFileSync(path.join(kept, "share.json"), "utf8"),
    );
    expect(summary).toMatchObject({
      share_id: shareId,
      status: "ended",
      ended_reason: "removed",
      ended_at: 1_234_567,
    });
    expect(getShare(db, shareId)?.ended_at).toBe(1_234_567);
  });

  it("restores only from the copy made for this takedown", () => {
    const { shareId } = seedShare(db);
    storeDocument(shareId, ["Text"]);
    expect(run("end", shareId, "--reason", "removed", "--preserve")).toBe(0);
    const summaryFile = path.join(
      quarantineDir(baseDir, shareId),
      "share.json",
    );
    const summary = JSON.parse(readFileSync(summaryFile, "utf8"));
    expect(summary.ended_at).toBe(getShare(db, shareId)?.ended_at);
    writeFileSync(
      summaryFile,
      JSON.stringify({ ...summary, ended_at: summary.ended_at - 1 }),
    );
    expect(run("restore", shareId)).toBe(1);
    expect(getShare(db, shareId)?.status).toBe("ended");
  });

  it("restores a preserved share that never stored its document, empty", () => {
    const { shareId } = seedShare(db);
    expect(run("end", shareId, "--reason", "removed", "--preserve")).toBe(0);
    expect(
      existsSync(path.join(quarantineDir(baseDir, shareId), "document.ystate")),
    ).toBe(false);
    expect(run("restore", shareId)).toBe(0);
    expect(getShare(db, shareId)).toMatchObject({
      status: "committed",
      size_bytes: 0,
    });
    expect(isTombstoned(db, shareDocumentName(shareId))).toBe(false);
  });

  it("prints document newlines and tabs escaped, so text can't fake output", () => {
    const { shareId } = seedShare(db);
    storeDocument(shareId, ["Title", "a\nReports (0):\tfake"]);
    expect(run("inspect", shareId)).toBe(0);
    expect(out).toContain("  a\\nReports (0):\\tfake");
    expect(out.filter((line) => line.startsWith("Reports ("))).toHaveLength(1);
  });

  it("never restores a share its owner stopped", () => {
    const { shareId } = seedShare(db);
    db.prepare(
      "UPDATE shares SET status = 'ended', ended_reason = 'sharing_stopped' WHERE share_id = ?",
    ).run(shareId);
    expect(run("restore", shareId)).toBe(1);
    expect(err.at(-1)).toContain("sharing_stopped");
  });

  it("changes nothing on a database where sharing never ran", () => {
    db.close();
    db = new Database(":memory:");
    expect(run("list-reports")).toBe(1);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(),
    ).toEqual([]);
  });
});

describe("terminalSafe", () => {
  it("keeps newlines and tabs, replaces escapes and bidi overrides", () => {
    expect(terminalSafe("a\tb\nc")).toBe("a\tb\nc");
    expect(terminalSafe("\u001b[31mred\u009b")).toBe("\ufffd[31mred\ufffd");
    expect(terminalSafe("x\u202ey\u2066z")).toBe("x\ufffdy\ufffdz");
  });
});
