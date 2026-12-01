import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import { DOCUMENTS_SCHEMA } from "@/lib/hocus-persistence";
import {
  auditDocumentRoots,
  formatAudit,
  openAuditDatabase,
  parseAuditArgs,
} from "@/scripts/audit-doc-roots";

const SHARE = "share:0b0e0f6a-8c1d-4e2f-9a3b-4c5d6e7f8a9b";
const SANDBOX = "b1946ac9-2f7c-4c4e-9f5a-1f6b2d3c4e5f";

function paragraph(text: string, marks: Record<string, unknown> = {}) {
  const element = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text, marks);
  element.insert(0, [content]);
  return element;
}

function state(build: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  build(doc);
  return Y.encodeStateAsUpdate(doc);
}

/** The rows a production database can hold, legacy ones included. */
const FIXTURES: Record<string, Uint8Array> = {
  // Before the hyperlink/inlineCode rename: legacy `link` and `code` marks.
  [SANDBOX]: state((doc) =>
    doc
      .getXmlFragment("default")
      .insert(0, [
        paragraph("legacy link", { link: { href: "https://example.com" } }),
        paragraph("legacy code", { code: true }),
      ]),
  ),
  "plain-doc": state((doc) =>
    doc.getXmlFragment("default").insert(0, [paragraph("hello")]),
  ),
  playground: state((doc) =>
    doc.getXmlFragment("default").insert(0, [paragraph("playground")]),
  ),
  "global-tabs": state((doc) => {
    doc.getArray("tabs").push([{ id: SANDBOX, title: "Doc" }]);
    doc.getMap("meta").set("seeded", true);
  }),
  "global-tabs-e2e1": state((doc) => doc.getArray("tabs").push(["x"])),
  [SHARE]: state((doc) => {
    doc.getXmlFragment("default").insert(0, [paragraph("shared")]);
    doc.getMap("comments").set("t:AAAAAAAAAAAAAAAAAAAAAA", { v: 1 });
  }),
  // Strays: a live one, one whose content was deleted, and a tab list
  // holding an editor fragment.
  "stray-live": state((doc) => {
    doc.getXmlFragment("default").insert(0, [paragraph("x")]);
    doc.getMap("evil").set("payload", "x");
  }),
  "stray-proto": state((doc) => doc.getMap("__proto__").set("k", 1)),
  "stray-deleted": state((doc) => {
    doc.getArray("comments-v0").push([{ forged: true }]);
    doc.getArray("comments-v0").delete(0, 1);
  }),
  "global-tabs-stray": state((doc) =>
    doc.getXmlFragment("default").insert(0, [paragraph("x")]),
  ),
  broken: Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x0f, 0x01, 0x02]),
};

let dir: string;
let dbPath: string;

const hashes = () =>
  Object.fromEntries(
    readdirSync(dir).map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(path.join(dir, file)))
        .digest("hex"),
    ]),
  );

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "audit-doc-roots-"));
  dbPath = path.join(dir, "db.sqlite");
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(DOCUMENTS_SCHEMA);
  const insert = db.prepare(
    'INSERT INTO "documents" (name, data) VALUES (?, ?)',
  );
  for (const [name, data] of Object.entries(FIXTURES)) insert.run(name, data);
  insert.finalize();
  // A settled copy, as `.backup` or a `VACUUM INTO` backup leaves it.
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  db.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("auditDocumentRoots (comments design §7.1)", () => {
  it("tallies roots per kind and lists only the strays", () => {
    const before = hashes();
    const db = openAuditDatabase(dbPath);
    try {
      expect(() => db.exec("DELETE FROM documents")).toThrow();
      const audit = auditDocumentRoots(db);
      expect(audit.documents).toBe(Object.keys(FIXTURES).length);
      expect(audit.unreadable).toEqual(["broken"]);
      expect(audit.kinds.sandbox.roots).toEqual({
        default: { documents: 3, live: 3 },
        evil: { documents: 1, live: 1 },
        "comments-v0": { documents: 1, live: 0 },
        ["__proto__"]: { documents: 1, live: 1 },
      });
      expect(Object.hasOwn(Object.prototype, "documents")).toBe(false);
      expect(audit.kinds.playground.roots).toEqual({
        default: { documents: 1, live: 1 },
      });
      expect(audit.kinds.tabs.documents).toBe(3);
      expect(audit.kinds.share.roots).toEqual({
        default: { documents: 1, live: 1 },
        comments: { documents: 1, live: 1 },
      });
      expect(
        audit.outside.map(({ kind, root, documents, live, examples }) => [
          kind,
          root,
          documents,
          live,
          examples,
        ]),
      ).toEqual([
        ["tabs", "default", 1, 1, ["global-tabs-stray"]],
        ["sandbox", "comments-v0", 1, 0, ["stray-deleted"]],
        ["sandbox", "evil", 1, 1, ["stray-live"]],
        ["sandbox", "__proto__", 1, 1, ["stray-proto"]],
      ]);
      const text = formatAudit(dbPath, audit);
      expect(text).toContain(
        'sandbox "evil": 1 documents, 1 with live entries',
      );
      expect(text).toContain("refused with HOCUS_ROOT_ALLOWLIST=on");
    } finally {
      db.close();
    }
    expect(hashes()).toEqual(before);
  });

  it("passes a database with only allowed roots", () => {
    const db = new Database(":memory:");
    db.exec(DOCUMENTS_SCHEMA);
    db.prepare('INSERT INTO "documents" (name, data) VALUES (?, ?)').run(
      "plain-doc",
      FIXTURES["plain-doc"],
    );
    const audit = auditDocumentRoots(db);
    db.close();
    expect(audit.outside).toEqual([]);
    expect(formatAudit(":memory:", audit)).toContain(
      "Every stored root is allowed for its document kind.",
    );
  });

  it("the CLI reads the WAL database without writing a byte", async () => {
    const before = hashes();
    const run = Bun.spawn(
      ["bun", "scripts/audit-doc-roots.ts", dbPath, "--json"],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, out] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
    ]);
    expect(code).toBe(2);
    expect(JSON.parse(out).outside).toHaveLength(4);
    expect(hashes()).toEqual(before);
  });

  it("the CLI refuses a database whose WAL holds unmerged pages", async () => {
    const livePath = path.join(dir, "live.sqlite");
    const live = new Database(livePath);
    try {
      live.exec("PRAGMA journal_mode = WAL;");
      live.exec(DOCUMENTS_SCHEMA);
      live
        .prepare('INSERT INTO "documents" (name, data) VALUES (?, ?)')
        .run("plain-doc", FIXTURES["plain-doc"]);
      const run = Bun.spawn(["bun", "scripts/audit-doc-roots.ts", livePath], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, err] = await Promise.all([
        run.exited,
        new Response(run.stderr).text(),
      ]);
      expect(code).toBe(1);
      expect(err).toContain(".backup audit.sqlite");
    } finally {
      live.close();
      for (const suffix of ["", "-wal", "-shm"])
        rmSync(`${livePath}${suffix}`, { force: true });
    }
  });

  it("the CLI needs a path and never falls back to DB_PATH", async () => {
    const run = Bun.spawn(["bun", "scripts/audit-doc-roots.ts", "--json"], {
      env: { ...process.env, DB_PATH: dbPath },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("Usage: bun scripts/audit-doc-roots.ts <path");
    expect(parseAuditArgs(["--limit", "5", "copy.sqlite"])).toEqual({
      path: "copy.sqlite",
      json: false,
      limit: 5,
    });
    expect(parseAuditArgs(["--json"]).path).toBeNull();
  });

  it("the CLI exits 1 without creating a missing database", async () => {
    const missing = path.join(dir, "missing.sqlite");
    const run = Bun.spawn(["bun", "scripts/audit-doc-roots.ts", missing], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await run.exited).toBe(1);
    expect(existsSync(missing)).toBe(false);
  });
});
