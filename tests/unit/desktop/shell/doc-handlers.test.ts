import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { StorageCallError } from "@/desktop/storage/client";

const A = 1;
const B = 2;

function setup(
  opts: {
    windowDocs?: Record<number, string>;
    shared?: { value: boolean };
  } = {},
) {
  const registry = new OpenDocRegistry();
  const calls: Array<{ op: string; args: unknown }> = [];
  const focused: number[] = [];
  const flushed: Array<[number, number]> = [];
  const failNext: { code?: string } = {};
  const call = (async (op: string, args: unknown) => {
    calls.push({ op, args });
    if (failNext.code) {
      const code = failNext.code;
      failNext.code = undefined;
      throw new StorageCallError({
        code: code as never,
        retryable: false,
        message: code,
      });
    }
    switch (op) {
      case "load":
        return { snapshot: null, updates: [], maxSeq: 0, schema: 0 };
      case "append":
        return 7;
      case "getRemote":
        return opts.shared?.value ? { docId, status: "live" } : null;
      case "compact":
        return { foreign: null };
      case "createDoc":
        return { id: crypto.randomUUID(), lineage: "l", linkKey: "k", rev: 1 };
      case "docIdentity":
        return { lineage: "lineage-1", schema: 0 };
      default:
        return null;
    }
  }) as StorageCall;
  const docHandlers = createDocHandlers({
    registry,
    call,
    focusWindow: (id) => focused.push(id),
    windowDoc: (id) => opts.windowDocs?.[id] ?? null,
    build: "test-build",
    onFlushed: (w, r) => flushed.push([w, r]),
  });
  const { handlers } = docHandlers;
  return { registry, calls, focused, flushed, failNext, handlers, docHandlers };
}

const docId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const record = { origin: "local", update: new Uint8Array([1, 2, 3]) };

describe("doc-handlers", () => {
  test("app.hello refuses another build and returns the window's document and app focus", async () => {
    const { handlers } = setup({ windowDocs: { [A]: docId } });
    expect(await handlers["app.hello"](A, { build: "other" })).toEqual({
      ok: false,
      error: { code: "build_mismatch", retryable: false },
    });
    // App focus is true unless main says otherwise (the derive queue's duty cycle).
    expect(await handlers["app.hello"](A, { build: "test-build" })).toEqual({
      ok: true,
      value: { docId, appFocused: true },
    });
  });

  test("dispatch refuses everything but app.hello until the window says hello", async () => {
    const { docHandlers, calls } = setup();
    const mismatch = {
      ok: false,
      error: { code: "build_mismatch", retryable: false },
    } as const;
    expect(await docHandlers.dispatch("doc.open", A, { docId })).toEqual(
      mismatch,
    );
    await docHandlers.dispatch("app.hello", A, { build: "other" });
    expect(await docHandlers.dispatch("doc.open", A, { docId })).toEqual(
      mismatch,
    );
    await docHandlers.dispatch("app.hello", A, { build: "test-build" });
    expect((await docHandlers.dispatch("doc.open", A, { docId })).ok).toBe(
      true,
    );
    expect(await docHandlers.dispatch("doc.flush", B, {})).toEqual(mismatch);
    docHandlers.forgetWindow(A);
    expect(await docHandlers.dispatch("doc.flush", A, {})).toEqual(mismatch);
    expect(calls.filter((c) => c.op === "load")).toHaveLength(1);
  });

  test("invalid arguments never reach storage", async () => {
    const { handlers, calls } = setup();
    for (const raw of [
      undefined,
      {},
      { docId: "playground" },
      { docId, owner: "w2" },
      [docId],
    ]) {
      const result = await handlers["doc.open"](A, raw);
      expect(result).toEqual({
        ok: false,
        error: { code: "invalid_argument", retryable: false },
      });
    }
    expect(calls).toEqual([]);
  });

  test("doc.open claims for the window and loads with its owner id", async () => {
    const { handlers, calls, registry } = setup();
    const result = await handlers["doc.open"](A, { docId });
    expect(result.ok).toBe(true);
    expect(registry.holder(docId)).toBe(A);
    expect(calls).toEqual([{ op: "load", args: { docId, owner: "w1" } }]);
    // Idempotent for the same window.
    expect((await handlers["doc.open"](A, { docId })).ok).toBe(true);
  });

  test("doc.open from another window is already_open and focuses the holder", async () => {
    const { handlers, focused, calls } = setup();
    await handlers["doc.open"](A, { docId });
    const result = await handlers["doc.open"](B, { docId });
    expect(result).toEqual({
      ok: false,
      error: { code: "already_open", retryable: false },
    });
    expect(focused).toEqual([A]);
    expect(calls.filter((c) => c.op === "load")).toHaveLength(1);
  });

  test("a failed load releases the claim unless main opened the window for it", async () => {
    const plain = setup();
    plain.failNext.code = "not_found";
    expect(await plain.handlers["doc.open"](A, { docId })).toEqual({
      ok: false,
      error: { code: "not_found", retryable: false },
    });
    expect(plain.registry.holder(docId)).toBeUndefined();

    const opened = setup({ windowDocs: { [A]: docId } });
    opened.registry.claim(docId, A);
    opened.failNext.code = "not_found";
    await opened.handlers["doc.open"](A, { docId });
    expect(opened.registry.holder(docId)).toBe(A);
  });

  test("lineage answers only the window holding the document", async () => {
    const { handlers, registry } = setup();
    expect(await handlers["doc.lineage"](B, { docId })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    registry.claim(docId, A);
    expect(await handlers["doc.lineage"](A, { docId })).toEqual({
      ok: true,
      value: { lineage: "lineage-1", share: null },
    });
  });

  test("append, compact and close need the window to hold the document", async () => {
    const { handlers, calls } = setup();
    const forbidden = {
      ok: false,
      error: { code: "forbidden", retryable: false },
    } as const;
    expect(await handlers["doc.append"](B, { docId, record })).toEqual(
      forbidden,
    );
    expect(
      await handlers["doc.compact"](B, {
        docId,
        state: new Uint8Array(1),
        upToSeq: 1,
      }),
    ).toEqual(forbidden);
    expect(await handlers["doc.close"](B, { docId })).toEqual(forbidden);
    expect(calls).toEqual([]);

    await handlers["doc.open"](A, { docId });
    expect(await handlers["doc.append"](A, { docId, record })).toEqual({
      ok: true,
      value: 7,
    });
    expect(calls.at(-1)).toEqual({
      op: "append",
      args: { docId, owner: "w1", record },
    });
  });

  test("a `remote` batch after the share is gone is stored as `local`, and later edits follow (#323 review)", async () => {
    const remote = { origin: "remote", update: new Uint8Array([1]) };
    const local = { origin: "local", update: new Uint8Array([2]) };
    const shared = { value: true };
    const h = setup({ shared });
    await h.handlers["doc.open"](A, { docId });
    expect(
      await h.handlers["doc.append"](A, { docId, record: remote }),
    ).toEqual({ ok: true, value: 7 });
    // Stop sharing (or Keep as Local, or leaving from Trash) deletes the
    // row while the provider's last batch is still queued.
    shared.value = false;
    expect(
      await h.handlers["doc.append"](A, { docId, record: remote }),
    ).toEqual({ ok: true, value: 7 });
    expect(await h.handlers["doc.append"](A, { docId, record: local })).toEqual(
      { ok: true, value: 7 },
    );
    const stored = h.calls
      .filter((c) => c.op === "append")
      .map((c) => (c.args as { record: { origin: string } }).record.origin);
    expect(stored).toEqual(["remote", "local", "local"]);
  });

  test("close releases the claim, so another window can open it", async () => {
    const { handlers, registry } = setup();
    await handlers["doc.open"](A, { docId });
    expect((await handlers["doc.close"](A, { docId })).ok).toBe(true);
    expect(registry.holder(docId)).toBeUndefined();
    expect((await handlers["doc.open"](B, { docId })).ok).toBe(true);
  });

  test("a dead transport is library_unavailable, retryable", async () => {
    const registry = new OpenDocRegistry();
    const { handlers } = createDocHandlers({
      registry,
      call: (async () => {
        throw new Error("worker gone");
      }) as StorageCall,
      focusWindow: () => {},
      windowDoc: () => null,
    });
    expect(await handlers["doc.flush"](A, {})).toEqual({
      ok: false,
      error: { code: "library_unavailable", retryable: true },
    });
  });

  test("a test build's library-down hook refuses library calls, never doc.open (#480)", async () => {
    let down = true;
    const calls: string[] = [];
    const { handlers } = createDocHandlers({
      registry: new OpenDocRegistry(),
      call: (async (op: string) => {
        calls.push(op);
        return op === "load"
          ? { snapshot: null, updates: [], maxSeq: 0, schema: 0, trashed: true }
          : null;
      }) as StorageCall,
      focusWindow: () => {},
      windowDoc: () => null,
      libraryDown: () => down,
    });
    expect(await handlers["index.sidebar"](A, {})).toEqual({
      ok: false,
      error: { code: "library_unavailable", retryable: true },
    });
    // The content still opens, with storage's Trash answer.
    const opened = await handlers["doc.open"](A, { docId });
    expect(opened).toMatchObject({ ok: true, value: { trashed: true } });
    expect(calls).toEqual(["load"]);
    down = false;
    expect((await handlers["index.sidebar"](A, {})).ok).toBe(true);
  });

  test("index.createDoc takes the renderer's UUID and forwards it", async () => {
    const { handlers, calls } = setup();
    const id = crypto.randomUUID();
    const result = await handlers["index.createDoc"](A, { id, title: "Notes" });
    expect(result.ok).toBe(true);
    expect(calls).toEqual([{ op: "createDoc", args: { id, title: "Notes" } }]);
    // The id-less create this replaced is gone.
    expect(Object.hasOwn(handlers, "index.create")).toBe(false);
  });

  test("shell.openLink answers whether main opened it (N2)", async () => {
    const opened: Array<[number, string]> = [];
    const { handlers } = createDocHandlers({
      registry: new OpenDocRegistry(),
      call: (async () => null) as StorageCall,
      focusWindow: () => {},
      windowDoc: () => null,
      openLink: (windowId, url) => {
        opened.push([windowId, url]);
        return url.startsWith("https:");
      },
    });
    expect(
      await handlers["shell.openLink"](A, { url: "https://example.com/" }),
    ).toEqual({ ok: true, value: { opened: true } });
    expect(
      await handlers["shell.openLink"](A, { url: "http://example.com/" }),
    ).toEqual({ ok: true, value: { opened: false } });
    expect((await handlers["shell.openLink"](A, { url: 3 })).ok).toBe(false);
    expect(
      (await handlers["shell.openLink"](A, { url: "x".repeat(5000) })).ok,
    ).toBe(false);
    expect(opened).toEqual([
      [A, "https://example.com/"],
      [A, "http://example.com/"],
    ]);
  });

  test("app.flushed reaches the coordinator", async () => {
    const { handlers, flushed } = setup();
    await handlers["app.flushed"](A, { requestId: 3 });
    expect(flushed).toEqual([[A, 3]]);
  });

  test("fuzz: a window that doesn't hold a document never reaches append", async () => {
    const { handlers, calls, registry } = setup();
    registry.claim(docId, A);
    for (let i = 0; i < 1000; i++) {
      const window = 2 + (i % 50);
      const result = await handlers["doc.append"](window, {
        docId: i % 2 ? docId : crypto.randomUUID(),
        record,
      });
      expect(result.ok).toBe(false);
    }
    expect(calls.filter((c) => c.op === "append")).toEqual([]);
  });
});
