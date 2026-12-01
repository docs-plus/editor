/**
 * `share-admin comments <share-id>` (comments design §7.6, P4.2f-2):
 * threads with authors, times and the first 80 characters, terminal-safe,
 * read without writing.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import { shareDocumentName } from "@/lib/sharing/share-name";
import { runShareAdmin } from "@/scripts/share-admin";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const NOW = Date.UTC(2026, 11, 1);
const T1 = "T".repeat(22);
const T2 = "U".repeat(22);
const M1 = "M".repeat(22);
const ALICE = { id: "A".repeat(22), n: "Alice", k: "#64B5F6" };
const MALLORY = { id: "B".repeat(22), n: "Mallory", k: "#64B5F6" };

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

function storeComments(shareId: string): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("some quoted text");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("default").push([paragraph]);
  const at = (index: number) =>
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(text, index),
    );
  const map = doc.getMap("comments");
  map.set(`t:${T1}`, { v: 1, q: "some quoted", c: NOW, au: ALICE });
  map.set(`a:${T1}`, { s: at(0), e: at(4) });
  map.set(`m:${T1}:${T1}`, { au: ALICE, b: "First message", c: NOW });
  map.set(`m:${T1}:${M1}`, {
    au: MALLORY,
    b: `Spam \u001b[31m${"x".repeat(200)}`,
    c: NOW + 1000,
    ed: NOW + 2000,
  });
  map.set(`t:${T2}`, { v: 1, q: "gone", c: NOW + 5000, au: MALLORY });
  map.set(`s:${T2}`, { r: true, at: NOW, by: ALICE });
  map.set(`m:${T2}:${T2}`, { au: MALLORY, c: NOW + 5000, del: true });
  map.set(`m:${"Z".repeat(22)}:${M1}`, { au: MALLORY, b: "orphan", c: NOW });
  const state = Y.encodeStateAsUpdate(doc);
  db.prepare('INSERT INTO "documents" ("name", "data") VALUES (?, ?)').run(
    shareDocumentName(shareId),
    state,
  );
  return state;
}

beforeEach(() => {
  db = createShareDb();
  baseDir = mkdtempSync(path.join(tmpdir(), "share-admin-comments-"));
  out = [];
  err = [];
});

afterEach(() => {
  db.close();
  rmSync(baseDir, { recursive: true, force: true });
});

describe("share-admin comments", () => {
  it("lists threads with authors, times and 80-character previews", () => {
    const { shareId } = seedShare(db);
    const state = storeComments(shareId);
    expect(run("comments", shareId)).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Threads (2), 1 orphaned key(s):");
    expect(text).toContain(
      `${T1}  2026-12-01T00:00:00.000Z  Alice (${ALICE.id})  open`,
    );
    expect(text).toContain('on "some quoted"');
    expect(text).toContain("Alice (AAAAAAAAAAAAAAAAAAAAAA): First message");
    expect(text).toContain("resolved");
    expect(text).toContain("(deleted)");
    expect(text).toContain("(edited)");
    // Terminal escapes are replaced; bodies are cut at 80 characters.
    expect(text).not.toContain("\u001b");
    const spam = out.find(
      (line) => line.includes("Mallory") && line.includes("Spam"),
    );
    expect(spam?.split(": ")[1]?.replace("  (edited)", "")).toHaveLength(80);

    out = [];
    expect(run("comments", shareId, "--json")).toBe(0);
    const listing = JSON.parse(out.join("\n"));
    expect(
      listing.threads.map((thread: { tid: string }) => thread.tid),
    ).toEqual([T1, T2]);
    expect(listing.threads[0].detached).toBe(false);
    // Read only: the stored state is unchanged.
    const row = db
      .prepare('SELECT data FROM "documents" WHERE name = ?')
      .get(shareDocumentName(shareId)) as { data: Uint8Array };
    expect(Buffer.from(row.data).equals(Buffer.from(state))).toBe(true);
  });

  it("prints unchecked stored values on one line each, without throwing", () => {
    // Stored while HOCUS_COMMENTS was off: nothing checked these values.
    const { shareId } = seedShare(db);
    const doc = new Y.Doc();
    const map = doc.getMap("comments");
    const forged = {
      id: "C".repeat(22),
      n: `Eve\n  ${T1}  2026-12-01T00:00:00.000Z  Alice (${ALICE.id})  open\t${"y".repeat(100)}`,
      k: "#64B5F6",
    };
    map.set(`t:${T1}`, { v: 1, q: 42, c: -1e300, au: forged });
    map.set(`m:${T1}:${T1}`, { au: forged, b: "hi", c: NOW, ed: "soon" });
    map.set(`t:${T2}`, { v: 1, c: NOW + 1 });
    map.set(`m:${T2}:${M1}`, { b: ["not", "text"], c: Number.NaN });
    // A head that isn't an object: its thread is left out, both keys orphaned.
    map.set(`t:${M1}`, null);
    map.set(`m:${M1}:${M1}`, 7);
    db.prepare('INSERT INTO "documents" ("name", "data") VALUES (?, ?)').run(
      shareDocumentName(shareId),
      Y.encodeStateAsUpdate(doc),
    );
    expect(run("comments", shareId)).toBe(0);
    // One printed line per row: 1 header, 2 per thread, 1 per message.
    expect(out).toHaveLength(7);
    expect(out[0]).toBe("Threads (2), 2 orphaned key(s):");
    for (const line of out) expect(line).not.toMatch(/[\n\t]/);
    // The forged line shows as a name, escaped and cut at the 40-unit limit.
    const fakeName = `Eve\\n  ${T1}  2026-12-01`;
    expect(out[1]).toBe(
      `  ${T1}  -  ${fakeName} (${"C".repeat(22)})  open, detached`,
    );
    expect(out[2]).toBe('    on ""');
    expect(out[3]).toBe(
      `    2026-12-01T00:00:00.000Z  ${fakeName} (${"C".repeat(22)}): hi`,
    );
    // A thread and a message without an author or text.
    expect(out[4]).toBe(
      `  ${T2}  2026-12-01T00:00:00.001Z   ()  open, detached`,
    );
    expect(out[6]).toBe("    -   (): ");
  });

  it("refuses a bad id and reports a share without a document", () => {
    const { shareId } = seedShare(db);
    expect(run("comments", "not-a-share")).toBe(2);
    expect(run("comments", shareId)).toBe(1);
    expect(err.join("\n")).toContain("No stored document");
  });
});
