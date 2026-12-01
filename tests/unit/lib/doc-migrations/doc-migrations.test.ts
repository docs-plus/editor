import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  DOC_MIGRATIONS,
  DOC_SCHEMA,
  type DocMigration,
  planDocMigrations,
  runDocMigrations,
} from "@/lib/doc-migrations";

const steps: DocMigration[] = [
  { to: 1, migrate: (doc) => doc.getMap("m").set("one", true) },
  { to: 2, migrate: (doc) => doc.getMap("m").set("two", true) },
];

describe("document migrations", () => {
  test("schema 1 marks documents that may hold chips (C8): a no-op step", () => {
    expect(DOC_MIGRATIONS.map((step) => step.to)).toEqual([1]);
    expect(DOC_SCHEMA).toBe(1);
    expect(planDocMigrations(1)).toEqual({ kind: "current" });
    const plan = planDocMigrations(0);
    expect(plan.kind).toBe("migrate");
    // Nothing in the content changes.
    const doc = new Y.Doc();
    doc.getXmlFragment("default").insert(0, [new Y.XmlText("x")]);
    const before = Y.encodeStateAsUpdate(doc);
    if (plan.kind === "migrate")
      for (const step of plan.steps) step.migrate(doc);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  test("a newer document is too new", () => {
    expect(planDocMigrations(DOC_SCHEMA + 1)).toEqual({ kind: "too_new" });
  });

  test("plans only the missing steps", () => {
    const plan = planDocMigrations(1, steps);
    expect(plan).toMatchObject({ kind: "migrate", schemaTo: 2 });
    expect(plan.kind === "migrate" && plan.steps.map((s) => s.to)).toEqual([2]);
  });

  test("refuses a gap in the list", () => {
    expect(() =>
      planDocMigrations(0, [{ to: 2, migrate: () => {} }]),
    ).toThrow();
  });

  test("runs every step in one transaction under the given origin", () => {
    const doc = new Y.Doc();
    const origin = Symbol("migration");
    const seen: unknown[] = [];
    doc.on("update", (_u: Uint8Array, o: unknown) => seen.push(o));
    expect(runDocMigrations(doc, planDocMigrations(0, steps), origin)).toBe(2);
    expect(seen).toEqual([origin]);
    expect(doc.getMap("m").toJSON()).toEqual({ one: true, two: true });
    expect(runDocMigrations(doc, { kind: "current" }, origin)).toBeNull();
  });
});
