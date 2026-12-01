import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { DOCUMENTS_SCHEMA } from "@/lib/hocus-persistence";
import {
  auditDocumentLoads,
  openLoadAuditDatabase,
} from "@/scripts/audit-document-loads";

/** A state bricked by the 24-byte poison (stored before the guard refused it). */
function bricked(): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("hello")]);
  doc.getXmlFragment("default").insert(0, [paragraph]);
  const client = doc.clientID;
  const state = Y.getState(doc.store, client);
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint(encoder, 2);
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, state - 1);
  encoding.writeUint8(encoder, 4 | 0x40);
  encoding.writeVarUint(encoder, 4242);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarString(encoder, "x");
  encoding.writeUint8(encoder, 4 | 0x80);
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, state + 5);
  encoding.writeVarString(encoder, "y");
  encoding.writeVarUint(encoder, 0);
  Y.applyUpdate(doc, encoding.toUint8Array(encoder));
  return Y.encodeStateAsUpdate(doc);
}

/** An editor document; `extra` adds to its fragment's top level. */
function editorDoc(extra?: (fragment: Y.XmlFragment) => void): Uint8Array {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", 1 as never);
  heading.insert(0, [new Y.XmlText("Title")]);
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, [heading]);
  extra?.(fragment);
  return Y.encodeStateAsUpdate(doc);
}

function healthy(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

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
  dir = mkdtempSync(path.join(tmpdir(), "audit-loads-"));
  dbPath = path.join(dir, "db.sqlite");
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(DOCUMENTS_SCHEMA);
  const insert = db.prepare(
    'INSERT INTO "documents" (name, data) VALUES (?, ?)',
  );
  insert.run("playground", healthy("play"));
  insert.run("global-tabs", healthy("tabs"));
  insert.run("bricked-doc", bricked());
  insert.run("fine-doc", healthy("fine"));
  insert.run("editor-doc", editorDoc());
  // Stored from an update overlapping a pending struct (y-tiptap throws).
  insert.run(
    "loose-root-doc",
    editorDoc((fragment) => fragment.insert(1, [new Y.XmlText("loose")])),
  );
  insert.run(
    "other-build-doc",
    editorDoc((fragment) => fragment.insert(1, [new Y.XmlElement("widget")])),
  );
  insert.finalize();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  db.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("audit-document-loads", () => {
  it("lists the documents that no longer load or open", () => {
    const before = hashes();
    const db = openLoadAuditDatabase(dbPath);
    try {
      expect(() => db.exec("DELETE FROM documents")).toThrow();
      expect(auditDocumentLoads(db)).toEqual({
        documents: 7,
        unloadable: ["bricked-doc"],
        unopenable: [
          {
            name: "loose-root-doc",
            error: "Method unimplemented",
            looseRootItems: 1,
          },
        ],
        schemaMismatches: 1,
      });
    } finally {
      db.close();
    }
    expect(hashes()).toEqual(before);
  });

  it("the CLI needs a path, exits 2 with the list, and writes nothing", async () => {
    const before = hashes();
    const run = (args: string[]) =>
      Bun.spawn(["bun", "scripts/audit-document-loads.ts", ...args], {
        env: { ...process.env, DB_PATH: dbPath },
        stdout: "pipe",
        stderr: "pipe",
      });
    const noPath = run([]);
    expect(await noPath.exited).toBe(1);
    expect(await new Response(noPath.stderr).text()).toContain("Usage:");
    const audit = run([dbPath, "--json"]);
    const [code, out] = await Promise.all([
      audit.exited,
      new Response(audit.stdout).text(),
    ]);
    expect(code).toBe(2);
    expect(JSON.parse(out).unloadable).toEqual(["bricked-doc"]);
    expect(JSON.parse(out).unopenable[0].name).toBe("loose-root-doc");
    expect(hashes()).toEqual(before);
  });
});
