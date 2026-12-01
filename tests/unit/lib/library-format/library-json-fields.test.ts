/**
 * Every column of every desktop table and every field of every web store
 * is accounted for by exactly one `fields.ts` list (offline data-model
 * revision §3.6), checked against a real format 2 library and a real web
 * library, so a new column can't silently go missing from `library.json`
 * or leak into it. Also keeps the format's limits equal to the engines'.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { MAX_TITLE_LENGTH as DESKTOP_MAX_TITLE } from "@/desktop/storage/engine/content";
import { SAFE_ID as ENGINE_SAFE_ID } from "@/desktop/storage/engine/library-index";
import {
  CARRIED_FIELDS,
  CONTENT_STORES,
  DERIVED_FIELDS,
  NESTED_FIELDS,
  PLATFORM_ONLY_FIELDS,
  WEB_INDEX_SENTINELS,
} from "@/lib/library-format/fields";
import type {
  LibraryJsonBlob,
  LibraryJsonDoc,
  LibraryJsonDocBlob,
  LibraryJsonDocView,
  LibraryJsonFolder,
  LibraryJsonImportSource,
  LibraryJsonTag,
} from "@/lib/library-format/schema";
import { MAX_TITLE_LENGTH, SAFE_ID } from "@/lib/library-format/validate";
import { MAX_TITLE_LENGTH as WEB_MAX_TITLE } from "@/lib/platform/web/library/idb-doc-store";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import {
  readWebLibraryStores,
  webStoresFromLibraryJson,
} from "@/lib/platform/web/library/library-json";
import { STORE_NAMES_V1 } from "@/lib/platform/web/library/library-schema";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";
import { rawDb } from "@/tests/helpers/storage-repair";

type Lists = Record<string, readonly string[] | "*">;

/** `table.field` → the lists it is in (`table.*` covers the whole table). */
function classify(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (list: string, tables: Lists) => {
    for (const [table, fields] of Object.entries(tables))
      for (const field of fields === "*" ? ["*"] : fields) {
        const key = `${table}.${field}`;
        out.set(key, [...(out.get(key) ?? []), list]);
      }
  };
  add("carried", CARRIED_FIELDS);
  add("nested", NESTED_FIELDS);
  add("web-only", PLATFORM_ONLY_FIELDS.web);
  add("desktop-only", PLATFORM_ONLY_FIELDS.desktop);
  add("sentinel", WEB_INDEX_SENTINELS);
  add("derived", DERIVED_FIELDS);
  return out;
}

function unaccounted(columns: readonly string[]): string[] {
  const lists = classify();
  const content = new Set(Object.keys(CONTENT_STORES));
  return columns.filter((column) => {
    const table = column.split(".")[0];
    if (content.has(table)) return false;
    if (lists.has(`${table}.*`)) return false;
    return (lists.get(column) ?? []).length !== 1;
  });
}

const cleanUps: (() => void)[] = [];
afterEach(() => {
  for (const cleanUp of cleanUps.splice(0)) cleanUp();
});

describe("library.json field lists cover both platforms", () => {
  it("every desktop column of format 2 is in exactly one list", () => {
    const temp = createTempDir();
    const library = openTestLibrary(temp.dir, createTestHost(createClock()));
    cleanUps.push(() => {
      library.shutdown();
      temp.cleanUp();
    });
    const db = rawDb(library);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map((row) => String(row.name));
    const columns = tables.flatMap((table) =>
      db
        .prepare(`PRAGMA table_info("${table}")`)
        .all()
        .map((row) => `${table}.${String(row.name)}`),
    );
    expect(columns.length).toBeGreaterThan(60);
    expect(unaccounted(columns)).toEqual([]);
    // No list names a desktop column that doesn't exist (web-only entries aside).
    const webOnly = new Set([
      ...Object.keys(CONTENT_STORES),
      "docs.exported_at",
      "docs.md_at",
      "docs.list_key",
      "docs.stale",
      "folders.parent_key",
      "updates.writer",
      "snapshots.rev",
      "doc_tags.*",
      "links.*",
      "doc_headings.*",
    ]);
    const known = new Set(columns);
    const stale = [...classify().keys()].filter(
      (key) =>
        !webOnly.has(key) && !webOnly.has(key.split(".")[0]) && !known.has(key),
    );
    expect(stale).toEqual([]);
  });

  it("every web store is carried, derived or content, field by field", async () => {
    const web = await createFakeBrowser().open();
    cleanUps.push(() => web.close());
    await putWebStores(web, webStoresFromLibraryJson(richLibraryJson()));
    await createLibraryDoc(web, { title: "Fresh" });
    const stores = await readWebLibraryStores(web);
    const fields = (table: string, rows: readonly object[]) =>
      [...new Set(rows.flatMap((row) => Object.keys(row))).values()].map(
        (field) => `${table}.${field}`,
      );
    const columns = [
      ...fields("folders", stores.folders),
      ...fields("docs", stores.docs),
      ...fields("tags", stores.tags),
      ...fields("doc_tags", stores.docTags),
      ...fields("doc_view", stores.docViews),
      ...fields("import_sources", stores.importSources),
      ...fields("blobs", stores.blobs),
      ...fields("doc_blobs", stores.docBlobs),
    ];
    expect(unaccounted(columns)).toEqual([]);
    // Every store is either read above or left out whole.
    const read = new Set(columns.map((c) => c.split(".")[0]));
    const whole = new Set([
      ...Object.keys(CONTENT_STORES),
      "links",
      "headings",
    ]);
    expect(STORE_NAMES_V1.filter((s) => !read.has(s) && !whole.has(s))).toEqual(
      [],
    );
  });

  it("keeps the format's limits equal to both engines'", () => {
    expect(SAFE_ID.source).toBe(ENGINE_SAFE_ID.source);
    expect(MAX_TITLE_LENGTH).toBe(DESKTOP_MAX_TITLE);
    expect(MAX_TITLE_LENGTH).toBe(WEB_MAX_TITLE);
  });

  it("lists the same columns as the file's types", () => {
    type Same<A, B> = [A] extends [B]
      ? [B] extends [A]
        ? true
        : false
      : false;
    type Of<T extends keyof typeof CARRIED_FIELDS> =
      (typeof CARRIED_FIELDS)[T][number];
    const checks: true[] = [
      true satisfies Same<keyof LibraryJsonFolder, Of<"folders">>,
      true satisfies Same<
        Exclude<
          keyof LibraryJsonDoc,
          "tags" | "view" | "import_source" | "file"
        >,
        Of<"docs">
      >,
      true satisfies Same<keyof LibraryJsonTag, Of<"tags">>,
      true satisfies Same<keyof LibraryJsonDocView, Of<"doc_view">>,
      true satisfies Same<keyof LibraryJsonImportSource, Of<"import_sources">>,
      true satisfies Same<keyof LibraryJsonBlob, Of<"blobs">>,
      true satisfies Same<keyof LibraryJsonDocBlob, Of<"doc_blobs">>,
    ];
    expect(checks.every(Boolean)).toBe(true);
  });
});
