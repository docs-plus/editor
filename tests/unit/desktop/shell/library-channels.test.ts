/**
 * The library's `index.*` channels (P2.7 on desktop): the renderer's
 * op → channel map equals the contract's, main forwards each one to the
 * storage op of the same name after its guard and nothing else, the
 * guards refuse what a renderer must not send, and `app.openWindow` goes
 * to main's window opener.
 */
import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  CALL_CHANNELS,
  calls,
  LIBRARY_CHANNELS,
  LIBRARY_OPS,
  type TinydocyBridge,
} from "@/desktop/shared/ipc-contract";
import {
  LIBRARY_BUDGET_UNITS,
  LIBRARY_BUDGET_WINDOW_MS,
  MAX_LIBRARY_ITEMS,
} from "@/desktop/shared/limits";
import {
  createIpcLibraryCall,
  IPC_LIBRARY_CHANNELS,
} from "@/lib/platform/desktop/ipc-library-index";

const A = 1;
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
const REFUSED = {
  ok: false,
  error: { code: "invalid_argument", retryable: false },
} as const;

function setup(
  openWindow?: (w: number, docId: string) => Promise<boolean>,
  now?: () => number,
) {
  const seen: Array<{ op: string; args: unknown }> = [];
  const call = (async (op: string, args: unknown) => {
    seen.push({ op, args });
    return { op };
  }) as StorageCall;
  const { handlers } = createDocHandlers({
    registry: new OpenDocRegistry(),
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test-build",
    openWindow,
    now,
  });
  return { handlers, seen };
}

describe("library channels", () => {
  test("the renderer's channel map equals the contract's", () => {
    expect(IPC_LIBRARY_CHANNELS).toEqual(LIBRARY_CHANNELS);
    for (const channel of Object.values(LIBRARY_CHANNELS))
      expect(CALL_CHANNELS).toContain(channel);
  });

  test("each index.<op> channel forwards to storage op <op>", () => {
    for (const [channel, op] of Object.entries(LIBRARY_OPS)) {
      expect(channel).toBe(`index.${op}`);
      expect(LIBRARY_CHANNELS[op]).toBe(channel as never);
    }
    // flush rides doc.flush: one flush covers content and metadata.
    expect(LIBRARY_CHANNELS.flush).toBe("doc.flush");
  });

  test("main forwards the arguments unchanged and returns storage's answer", async () => {
    const { handlers, seen } = setup();
    const args = { items: [{ kind: "doc", id }], folderId: null };
    expect(await handlers["index.moveItems"](A, args)).toEqual({
      ok: true,
      value: { op: "moveItems" },
    });
    expect(await handlers["index.sidebar"](A, {})).toEqual({
      ok: true,
      value: { op: "sidebar" },
    });
    expect(seen).toEqual([
      { op: "moveItems", args },
      { op: "sidebar", args: {} },
    ]);
  });

  test("refused arguments never reach storage", async () => {
    const { handlers, seen } = setup();
    const refused: Array<[keyof typeof handlers, unknown]> = [
      ["index.sidebar", { all: true }],
      ["index.sidebar", undefined],
      // A renderer picks `doc` or `template` (TM1), nothing else, and
      // never a schema.
      ["index.createDoc", { id, kind: "folder" }],
      ["index.createDoc", { id, schema: 9 }],
      // New rows carry UUIDs the renderer minted.
      ["index.createDoc", { id: "doc-a" }],
      ["index.createDoc", { id, linkKey: "not-hex" }],
      ["index.createFolder", { id: "f-1", name: "Work" }],
      ["index.createFolder", { id, name: "x".repeat(201) }],
      ["index.renameFolder", { id: "../etc", name: "X" }],
      ["index.renameFolder", { id: "", name: "X" }],
      ["index.moveItems", { items: [{ kind: "tag", id }], folderId: null }],
      ["index.moveItems", { items: [{ kind: "doc", id }] }],
      [
        "index.moveItems",
        {
          items: Array.from({ length: MAX_LIBRARY_ITEMS + 1 }, () => ({
            kind: "doc",
            id,
          })),
          folderId: null,
        },
      ],
      ["index.setPlaceView", { place: "library", json: "x".repeat(1001) }],
      ["index.setPlaceView", { place: "library" }],
      ["index.setFolderView", { id, columns: { sort: "title" } }],
      ["index.snippets", { ids: [id, 42] }],
      ["index.searchTitles", { query: "q".repeat(201) }],
      ["index.createTag", { name: "x", id: "t-1" }],
      ["index.addTag", { docId: id, tagId: "a b" }],
      ["index.setSortKeys", { keys: [{ id, key: "k".repeat(257) }] }],
      ["index.trashDoc", { id, owner: "w2" }],
      ["index.purgeDoc", [id]],
    ];
    for (const [channel, raw] of refused) {
      const answer = await handlers[channel](A, raw);
      if (answer.ok) throw new Error(`${channel} accepted ${String(raw)}`);
      expect(answer).toEqual(REFUSED);
    }
    expect(seen).toEqual([]);
  });

  test("a request names at most 10,000 rows, each once", () => {
    expect(MAX_LIBRARY_ITEMS).toBe(10_000);
    const ids = Array.from({ length: 3 }, () => crypto.randomUUID());
    const move = calls["index.moveItems"].req;
    const items = ids.map((itemId) => ({ kind: "doc", id: itemId }));
    expect(move({ items, folderId: null })).toBe(true);
    // One folder named twice: the 19 s flood the review measured.
    expect(
      move({
        items: [...items, { kind: "doc", id: ids[0] }],
        folderId: null,
      }),
    ).toBe(false);
    // The same id as a document and as a folder are two rows.
    expect(
      move({
        items: [...items, { kind: "folder", id: ids[0] }],
        folderId: null,
      }),
    ).toBe(true);
    for (const channel of ["index.setPinKeys", "index.setSortKeys"] as const) {
      const g = calls[channel].req;
      expect(g({ keys: [{ id, key: "a" }] })).toBe(true);
      expect(
        g({
          keys: [
            { id, key: "a" },
            { id, key: "b" },
          ],
        }),
      ).toBe(false);
    }
    expect(calls["index.snippets"].req({ ids: [id, id] })).toBe(false);
  });

  test("each window has a budget of library calls, by rows", async () => {
    let clock = 1_000;
    const { handlers, seen } = setup(undefined, () => clock);
    const keys = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        id: `d-${at}`,
        key: `m${at}`,
      }));
    // Two full renumbers fit the budget; the third is refused, as is
    // every call after it until the window ends.
    for (let round = 0; round < 2; round++)
      expect(
        (await handlers["index.setSortKeys"](A, { keys: keys(10_000) })).ok,
      ).toBe(true);
    expect(LIBRARY_BUDGET_UNITS).toBe(20_000);
    const refused = {
      ok: false,
      error: { code: "rate_limited", retryable: true },
    } as const;
    expect(await handlers["index.setSortKeys"](A, { keys: keys(1) })).toEqual(
      refused,
    );
    expect(await handlers["index.sidebar"](A, {})).toEqual(refused);
    // Another window has its own budget.
    expect((await handlers["index.sidebar"](2, {})).ok).toBe(true);
    clock += LIBRARY_BUDGET_WINDOW_MS;
    expect((await handlers["index.sidebar"](A, {})).ok).toBe(true);
    expect(seen.filter((entry) => entry.op === "setSortKeys")).toHaveLength(2);
  });

  test("the guards accept what RpcLibraryIndex sends", () => {
    const accepted: Array<[keyof typeof calls, unknown]> = [
      [
        "index.createDoc",
        {
          id,
          linkKey: "0123456789abcdef0123456789abcdef",
          title: "Untitled",
          folderId: null,
          sortKey: "",
        },
      ],
      ["index.createFolder", { id, name: "Work", parentId: "f-work" }],
      [
        "index.setFolderView",
        { id, columns: { sort: "title", view: null, group: null } },
      ],
      ["index.setPlaceView", { place: "tag:t-1", json: null }],
      ["index.createTag", { name: "finance", id }],
      ["index.setPinKeys", { keys: [{ id: "doc-a", key: "p000001" }] }],
      ["index.snippets", { ids: ["doc-a", id] }],
    ];
    for (const [channel, raw] of accepted)
      expect(calls[channel].req(raw)).toBe(true);
  });

  test("the renderer adapter rejects a refusal with its code", async () => {
    const bridge = {
      build: "t",
      invoke: async () => ({
        ok: false,
        error: { code: "not_found", retryable: false },
      }),
      on: () => () => undefined,
    } as unknown as TinydocyBridge;
    const call = createIpcLibraryCall(bridge);
    await expect(call("restoreDoc", { id })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("app.openWindow goes to main's opener, which may refuse", async () => {
    const asked: Array<[number, string]> = [];
    const { handlers } = setup(async (windowId, docId) => {
      asked.push([windowId, docId]);
      return asked.length === 1;
    });
    expect(await handlers["app.openWindow"](A, { docId: id })).toEqual({
      ok: true,
      value: { opened: true },
    });
    expect(await handlers["app.openWindow"](A, { docId: id })).toEqual({
      ok: true,
      value: { opened: false },
    });
    expect(await handlers["app.openWindow"](A, { docId: "doc-a" })).toEqual(
      REFUSED,
    );
    expect(asked).toEqual([
      [A, id],
      [A, id],
    ]);
    // No opener (tests, the dev host): nothing opens.
    const bare = setup();
    expect(await bare.handlers["app.openWindow"](A, { docId: id })).toEqual({
      ok: true,
      value: { opened: false },
    });
  });
});
