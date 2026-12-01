/**
 * Per-document page width on desktop (P2.9c-2, preferences design §5.2,
 * §5.8): `view.get` and `view.setWidth`. The guard allows only the four
 * widths or null; main lets only the holding window write; the engine
 * keeps a `doc_view` row only while it says something, and the row of a
 * purged document cascades away.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  calls,
  channelAllowed,
  DOC_VIEW_WIDTHS,
} from "@/desktop/shared/ipc-contract";
import { DOC_VIEW_WIDTHS as ENGINE_WIDTHS } from "@/desktop/storage/engine/doc-view";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { PAGE_WIDTHS } from "@/lib/prefs/schema";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const A = 1;
const B = 2;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "1f8fad5b-d9cb-469f-a165-70867728950e";
const FORBIDDEN = {
  ok: false,
  error: { code: "forbidden", retryable: false },
} as const;

describe("doc view channels: contract", () => {
  test("the widths are lib/prefs's, the engine's and the table's", () => {
    expect([...DOC_VIEW_WIDTHS]).toEqual([...PAGE_WIDTHS]);
    expect([...ENGINE_WIDTHS]).toEqual([...PAGE_WIDTHS]);
  });

  test("view.setWidth's guard: a document id and one of four widths or null", () => {
    const guard = calls["view.setWidth"].req;
    expect(guard({ docId: DOC, width: "wide" })).toBe(true);
    expect(guard({ docId: DOC, width: null })).toBe(true);
    expect(guard({ docId: DOC, width: "huge" })).toBe(false);
    expect(guard({ docId: DOC, width: 46 })).toBe(false);
    expect(guard({ docId: DOC })).toBe(false);
    expect(guard({ docId: "not-a-uuid", width: "wide" })).toBe(false);
    expect(guard({ docId: DOC, width: "wide", extra: 1 })).toBe(false);
    expect(calls["view.get"].req({ docId: DOC })).toBe(true);
    expect(calls["view.get"].req({ docId: "../x" })).toBe(false);
  });

  test("document windows may use them; the Settings window may not", () => {
    for (const channel of ["view.get", "view.setWidth"]) {
      expect(channelAllowed("document", channel)).toBe(true);
      expect(channelAllowed("settings", channel)).toBe(false);
    }
  });
});

describe("doc view channels: main and the engine", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;
  let registry: OpenDocRegistry;

  const handlers = () => {
    let id = 0;
    const call = (async (op: string, args: unknown) => {
      const result = dispatch(library, {
        id: ++id,
        op,
        args,
      } as StorageRequest);
      if (!result.ok) throw result.error;
      return result.value;
    }) as StorageCall;
    return createDocHandlers({
      registry,
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    }).handlers;
  };

  const rows = () =>
    library["conn"]
      .prepare("SELECT doc_id, width FROM doc_view ORDER BY doc_id")
      .all();

  beforeEach(() => {
    temp = createTempDir("tinydocy-doc-view-");
    library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    library.createDoc({ id: OTHER });
    registry = new OpenDocRegistry();
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  test("the holder sets and clears the width; any window reads it", async () => {
    const h = handlers();
    expect(await h["view.get"](B, { docId: DOC })).toEqual({
      ok: true,
      value: { width: null },
    });
    expect((await h["doc.open"](A, { docId: DOC })).ok).toBe(true);
    expect(await h["view.setWidth"](A, { docId: DOC, width: "wide" })).toEqual({
      ok: true,
      value: null,
    });
    expect(await h["view.get"](B, { docId: DOC })).toEqual({
      ok: true,
      value: { width: "wide" },
    });
    expect(rows()).toEqual([{ doc_id: DOC, width: "wide" }]);
    // Another document keeps the default.
    expect(await h["view.get"](A, { docId: OTHER })).toEqual({
      ok: true,
      value: { width: null },
    });
    // Reset: the row goes, so nothing is written by default (§5.8).
    await h["view.setWidth"](A, { docId: DOC, width: null });
    expect(rows()).toEqual([]);
  });

  test("a window that doesn't hold the document can't write its width", async () => {
    const h = handlers();
    await h["doc.open"](A, { docId: DOC });
    expect(await h["view.setWidth"](B, { docId: DOC, width: "full" })).toEqual(
      FORBIDDEN,
    );
    expect(rows()).toEqual([]);
  });

  test("the guard refuses a bad width before storage sees it", async () => {
    const h = handlers();
    await h["doc.open"](A, { docId: DOC });
    const refused = await h["view.setWidth"](A, {
      docId: DOC,
      width: "'; DROP TABLE docs; --",
    } as never);
    expect(refused.ok).toBe(false);
    expect(rows()).toEqual([]);
  });

  test("clearing keeps a row that still holds a place or the image consent", () => {
    library["conn"]
      .prepare(
        "INSERT INTO doc_view (doc_id, width, remote_images) VALUES (?, 'wide', 1)",
      )
      .run(DOC);
    library.setDocWidth(DOC, null);
    expect(
      library["conn"]
        .prepare("SELECT width, remote_images FROM doc_view")
        .all(),
    ).toEqual([{ width: null, remote_images: 1 }]);
  });

  test("an unknown document is not_found, and a purged one's row cascades", () => {
    expect(() =>
      library.setDocWidth("2f8fad5b-d9cb-469f-a165-70867728950e", "wide"),
    ).toThrow();
    library.setDocWidth(DOC, "narrow");
    library.trashDoc(DOC);
    // Trashed but still shown: readable and writable.
    expect(library.docWidth(DOC)).toBe("narrow");
    library.purgeDoc(DOC);
    expect(rows()).toEqual([]);
  });
});

describe("Settings › Page: Reset them", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;
  let registry: OpenDocRegistry;
  let told = 0;

  const handlers = () => {
    let id = 0;
    const call = (async (op: string, args: unknown) => {
      const result = dispatch(library, {
        id: ++id,
        op,
        args,
      } as StorageRequest);
      if (!result.ok) throw result.error;
      return result.value;
    }) as StorageCall;
    return createDocHandlers({
      registry,
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
      docWidthsChanged: () => {
        told++;
      },
    }).handlers;
  };

  beforeEach(() => {
    temp = createTempDir("tinydocy-doc-widths-");
    library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    library.createDoc({ id: OTHER });
    registry = new OpenDocRegistry();
    told = 0;
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  test("the reset channels are the Settings window's only", () => {
    for (const channel of [
      "view.widthCount",
      "view.resetWidths",
      "view.undoResetWidths",
    ]) {
      expect(channelAllowed("settings", channel)).toBe(true);
      expect(channelAllowed("document", channel)).toBe(false);
      expect(calls[channel as "view.widthCount"].req({})).toBe(true);
      expect(calls[channel as "view.widthCount"].req({ rows: [] })).toBe(false);
    }
  });

  test("count, reset in one go, tell the windows, and Undo from main's memory", async () => {
    const h = handlers();
    library.setDocWidth(DOC, "wide");
    library.setDocWidth(OTHER, "narrow");
    expect(await h["view.widthCount"](A, {})).toEqual({
      ok: true,
      value: { count: 2 },
    });
    expect(await h["view.resetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 2 },
    });
    expect(told).toBe(1);
    expect(library.docWidth(DOC)).toBeNull();
    expect(library.docWidthCount()).toBe(0);
    // A document purged before the Undo is skipped.
    library.trashDoc(OTHER);
    library.purgeDoc(OTHER);
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 1 },
    });
    expect(told).toBe(2);
    expect(library.docWidth(DOC)).toBe("wide");
    // Undo runs once: a second one restores nothing.
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 0 },
    });
  });

  test("a second reset (a double click) keeps the first one's Undo", async () => {
    const h = handlers();
    library.setDocWidth(DOC, "wide");
    expect(await h["view.resetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 1 },
    });
    expect(await h["view.resetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 0 },
    });
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 1 },
    });
    expect(library.docWidth(DOC)).toBe("wide");
  });

  test("Undo keeps a width chosen after the reset", async () => {
    const h = handlers();
    library.setDocWidth(DOC, "wide");
    library.setDocWidth(OTHER, "narrow");
    await h["view.resetWidths"](A, {});
    library.setDocWidth(DOC, "full"); // the document chose again
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 1 },
    });
    expect(library.docWidth(DOC)).toBe("full");
    expect(library.docWidth(OTHER)).toBe("narrow");
  });

  test("only the resetting window's Undo restores, until it reloads or closes", async () => {
    const created = createDocHandlers({
      registry,
      call: (async (op: string, args: unknown) => {
        const result = dispatch(library, {
          id: 1,
          op,
          args,
        } as StorageRequest);
        if (!result.ok) throw result.error;
        return result.value;
      }) as StorageCall,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    });
    const h = created.handlers;
    library.setDocWidth(DOC, "wide");
    await h["view.resetWidths"](A, {});
    expect(await h["view.undoResetWidths"](B, {})).toEqual({
      ok: true,
      value: { count: 0 },
    });
    created.forgetWindow(A); // the Settings window reloaded
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 0 },
    });
    expect(library.docWidth(DOC)).toBeNull();
  });

  test("a failed restore keeps the buffer, so Undo can be retried", async () => {
    let failNext = false;
    const h = createDocHandlers({
      registry,
      call: (async (op: string, args: unknown) => {
        if (op === "restoreDocWidths" && failNext) {
          failNext = false;
          throw { code: "library_unavailable" };
        }
        const result = dispatch(library, {
          id: 1,
          op,
          args,
        } as StorageRequest);
        if (!result.ok) throw result.error;
        return result.value;
      }) as StorageCall,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    }).handlers;
    library.setDocWidth(DOC, "wide");
    await h["view.resetWidths"](A, {});
    failNext = true;
    expect((await h["view.undoResetWidths"](A, {})).ok).toBe(false);
    expect(await h["view.undoResetWidths"](A, {})).toEqual({
      ok: true,
      value: { count: 1 },
    });
  });

  test("a reset keeps a row's other fields", () => {
    library["conn"]
      .prepare(
        "INSERT INTO doc_view (doc_id, width, remote_images) VALUES (?, 'full', 1)",
      )
      .run(DOC);
    library.setDocWidth(OTHER, "wide");
    const expected: { docId: string; width: "full" | "wide" }[] = [
      { docId: DOC, width: "full" },
      { docId: OTHER, width: "wide" },
    ];
    expect(library.clearDocWidths()).toEqual(
      expected.sort((a, b) => a.docId.localeCompare(b.docId)),
    );
    expect(
      library["conn"]
        .prepare("SELECT doc_id, width, remote_images FROM doc_view")
        .all(),
    ).toEqual([{ doc_id: DOC, width: null, remote_images: 1 }]);
  });
});
