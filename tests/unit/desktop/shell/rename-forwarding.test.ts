/**
 * Renaming a document another window holds (`rename-forwarding.ts`,
 * `doc.rename` / `doc.renamed`) and `app.showDocument`: main forwards the
 * rename to the holder and answers with its reply, only the window asked
 * may answer, a holder that goes away or stays silent fails the rename,
 * and a window can only say it shows a document it holds.
 */
import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  createRenameForwarding,
  MAX_PENDING_RENAMES,
  type RenameRequest,
} from "@/desktop/main/rename-forwarding";
import { LIBRARY_MAX_PENDING } from "@/desktop/shared/limits";

const A = 1;
const B = 2;
const C = 3;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 1));
}

function setup(options: { gone?: boolean } = {}) {
  const registry = new OpenDocRegistry();
  const sent: Array<{ windowId: number; request: RenameRequest }> = [];
  const timers: Array<() => void> = [];
  const renames = createRenameForwarding({
    registry,
    send: (windowId, request) => {
      sent.push({ windowId, request });
      return !options.gone;
    },
    setTimer: (_ms, run) => {
      timers.push(run);
      return () => {
        const at = timers.indexOf(run);
        if (at >= 0) timers.splice(at, 1);
      };
    },
  });
  return { registry, renames, sent, timers };
}

describe("rename forwarding", () => {
  test("no other holder: the caller renames it itself", async () => {
    const { registry, renames, sent } = setup();
    expect(await renames.request(A, DOC, "New")).toEqual({
      ok: true,
      value: { forwarded: false },
    });
    registry.claim(DOC, A);
    expect(await renames.request(A, DOC, "New")).toEqual({
      ok: true,
      value: { forwarded: false },
    });
    expect(sent).toEqual([]);
  });

  test("the holder renames it and main answers with its reply", async () => {
    const { registry, renames, sent } = setup();
    registry.claim(DOC, B);
    const answer = renames.request(A, DOC, "New");
    expect(sent).toEqual([
      { windowId: B, request: { requestId: 1, docId: DOC, title: "New" } },
    ]);
    // Only the window asked may answer, and only once.
    expect(renames.answer(C, 1, true, undefined)).toBe(false);
    expect(renames.answer(A, 1, true, undefined)).toBe(false);
    expect(renames.answer(B, 1, true, undefined)).toBe(true);
    expect(renames.answer(B, 1, true, undefined)).toBe(false);
    expect(await answer).toEqual({ ok: true, value: { forwarded: true } });
  });

  test("the holder's refusal comes back with a known code only", async () => {
    const { registry, renames } = setup();
    registry.claim(DOC, B);
    const readOnly = renames.request(A, DOC, "New");
    renames.answer(B, 1, false, "library_read_only");
    expect(await readOnly).toMatchObject({
      ok: false,
      error: { code: "library_read_only" },
    });
    const odd = renames.request(A, DOC, "New");
    renames.answer(B, 2, false, "<script>");
    expect(await odd).toMatchObject({
      ok: false,
      error: { code: "library_unavailable" },
    });
  });

  test("a holder that closes or is gone fails the rename; a silent one is late, not failed", async () => {
    const closing = setup();
    closing.registry.claim(DOC, B);
    const closed = closing.renames.request(A, DOC, "New");
    closing.renames.forgetWindow(B);
    expect(await closed).toMatchObject({
      ok: false,
      error: { code: "library_unavailable", retryable: true },
    });

    const silent = setup();
    silent.registry.claim(DOC, B);
    const waiting = silent.renames.request(A, DOC, "New");
    silent.timers[0]?.();
    // It may still be applying it: the caller keeps the new title.
    expect(await waiting).toEqual({
      ok: true,
      value: { forwarded: true, late: true },
    });
    // Its answer after the timeout is dropped.
    expect(silent.renames.answer(B, 1, false, "corrupt")).toBe(false);

    const gone = setup({ gone: true });
    gone.registry.claim(DOC, B);
    expect(await gone.renames.request(A, DOC, "New")).toMatchObject({
      ok: false,
      error: { code: "library_unavailable" },
    });
  });

  test("a window has a bounded number of renames waiting", async () => {
    const { registry, renames } = setup();
    registry.claim(DOC, B);
    for (let i = 0; i < MAX_PENDING_RENAMES; i++)
      void renames.request(A, DOC, `t${i}`);
    expect(await renames.request(A, DOC, "one more")).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    // Another window isn't held back by it.
    const other = renames.request(C, DOC, "fine");
    renames.answer(B, MAX_PENDING_RENAMES + 1, true, undefined);
    expect(await other).toEqual({ ok: true, value: { forwarded: true } });
  });
});

describe("doc.rename, doc.renamed and app.showDocument through main", () => {
  function handlers(clock = { now: 0 }) {
    const registry = new OpenDocRegistry();
    const shown: Array<[number, string | null]> = [];
    const requests: Array<[number, RenameRequest]> = [];
    const {
      handlers: raw,
      forgetWindow,
      closeWindow,
    } = createDocHandlers({
      registry,
      call: (async () => null) as StorageCall,
      focusWindow: () => {
        throw new Error("a rename never focuses a window");
      },
      windowDoc: () => null,
      build: "test-build",
      now: () => clock.now,
      showDocument: (windowId, docId) => shown.push([windowId, docId]),
      sendRenameRequest: (windowId, request) => {
        requests.push([windowId, request]);
        return true;
      },
    });
    return { raw, forgetWindow, closeWindow, registry, shown, requests };
  }

  test("a window says it shows a document only if it holds it", async () => {
    const { raw, registry, shown } = handlers();
    expect(await raw["app.showDocument"](A, { docId: DOC })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    registry.claim(DOC, A);
    expect(await raw["app.showDocument"](A, { docId: DOC })).toEqual({
      ok: true,
      value: null,
    });
    expect(shown).toEqual([[A, DOC]]);
    // A list: main forgets the document, held or not.
    expect(await raw["app.showDocument"](A, { docId: null })).toEqual({
      ok: true,
      value: null,
    });
    expect(shown).toEqual([
      [A, DOC],
      [A, null],
    ]);
    expect((await raw["app.showDocument"](A, { docId: "not-a-uuid" })).ok).toBe(
      false,
    );
  });

  test("doc.rename is charged to the window's library budget", async () => {
    const { raw, registry } = handlers();
    registry.claim(DOC, B);
    // It waits in the window's library queue like any library call: past
    // the queue's length it is refused before anything reaches the holder.
    const flood = Array.from({ length: LIBRARY_MAX_PENDING + 1 }, (_, i) =>
      raw["doc.rename"](A, { docId: DOC, title: `t${i}` }),
    );
    expect(await flood.at(-1)).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
  });

  test("a holder window that closes fails the rename it was asked", async () => {
    const { raw, registry, requests, closeWindow } = handlers();
    registry.claim(DOC, B);
    const pending = raw["doc.rename"](A, { docId: DOC, title: "Gone" });
    await until(() => requests.length > 0);
    closeWindow(B);
    expect(await pending).toMatchObject({
      ok: false,
      error: { code: "library_unavailable" },
    });
  });

  test("a rename round-trips through the holder", async () => {
    const { raw, registry, requests, forgetWindow } = handlers();
    registry.claim(DOC, B);
    const renamed = raw["doc.rename"](A, { docId: DOC, title: "New" });
    // It takes its turn in A's library queue, then reaches B.
    await until(() => requests.length > 0);
    expect(requests).toEqual([[B, { requestId: 1, docId: DOC, title: "New" }]]);
    expect(await raw["doc.renamed"](B, { requestId: 1, ok: true })).toEqual({
      ok: true,
      value: null,
    });
    expect(await renamed).toEqual({ ok: true, value: { forwarded: true } });
    // A stray answer is refused.
    expect((await raw["doc.renamed"](B, { requestId: 9, ok: true })).ok).toBe(
      false,
    );
    // The guard caps the title.
    expect(
      (await raw["doc.rename"](A, { docId: DOC, title: "x".repeat(201) })).ok,
    ).toBe(false);
    // A holder that reloads fails what it was asked.
    const pending = raw["doc.rename"](A, { docId: DOC, title: "Later" });
    await until(() => requests.length > 1);
    forgetWindow(B);
    expect(await pending).toMatchObject({ ok: false });
  });
});
