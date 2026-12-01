/**
 * Version history's `versions.*` channels (P4.8): the guards (no
 * `pre_wipe` from a renderer, a bounded name, positive ids), the round trip
 * through the handlers to the engine, and the renderer's adapter.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { calls, type TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { MAX_VERSION_LABEL as SHARED_MAX } from "@/desktop/shared/limits";
import type { Library } from "@/desktop/storage/engine/library";
import { MAX_VERSION_LABEL } from "@/desktop/storage/engine/versions";
import { createNodeHost } from "@/desktop/storage/node-host";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { createIpcVersions } from "@/lib/platform/desktop/ipc-versions";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const A = 1;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("versions channels: guards", () => {
  test("the shared name cap equals the engine's", () => {
    expect(SHARED_MAX).toBe(MAX_VERSION_LABEL);
  });

  test("list, read and save take only what they need", () => {
    expect(calls["versions.list"].req({ docId: DOC })).toBe(true);
    expect(calls["versions.list"].req({ docId: "x" })).toBe(false);
    expect(calls["versions.read"].req({ docId: DOC, id: 3 })).toBe(true);
    expect(calls["versions.read"].req({ docId: DOC, id: 0 })).toBe(false);
    expect(calls["versions.read"].req({ docId: DOC, id: 1.5 })).toBe(false);
    const save = calls["versions.save"].req;
    expect(save({ docId: DOC, kind: "auto" })).toBe(true);
    expect(save({ docId: DOC, kind: "labelled", label: "Draft" })).toBe(true);
    expect(save({ docId: DOC, kind: "pre_wipe" })).toBe(false);
    expect(save({ docId: DOC, kind: "labelled", label: "x".repeat(101) })).toBe(
      false,
    );
    expect(save({ docId: DOC, kind: "auto", extra: 1 })).toBe(false);
  });
});

describe("versions channels: main and storage", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;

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
      registry: new OpenDocRegistry(),
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    }).handlers;
  };

  beforeEach(() => {
    temp = createTempDir("tinydocy-version-ipc-");
    library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  test("save, list and read through the handlers and the renderer's adapter", async () => {
    const h = handlers();
    const bridge = {
      invoke: (channel: string, args: unknown) =>
        h[channel as keyof typeof h](A, args),
    } as unknown as TinydocyBridge;
    const versions = createIpcVersions(bridge);
    const named = await versions.save(DOC, "First draft");
    expect(named).toBeNumber();
    // Nothing changed since: the automatic one is that version.
    expect(await versions.save(DOC, null)).toBe(named);
    const list = await versions.list(DOC);
    expect(list.map((v) => [v.kind, v.label])).toEqual([
      ["labelled", "First draft"],
    ]);
    const state = await versions.read(DOC, named as number);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    expect(doc.getXmlFragment("default").length).toBe(0);
  });

  test("refusals come back with their codes", async () => {
    const h = handlers();
    expect(
      await h["versions.save"](A, { docId: DOC, kind: "labelled" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(await h["versions.read"](A, { docId: DOC, id: 99 })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(
      await h["versions.save"](A, {
        docId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        kind: "auto",
      }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
