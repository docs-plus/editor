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

const A = 1;
const B = 2;
const C = 3;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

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

  test("a holder that closes, is gone or stays silent fails the rename", async () => {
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
    expect(await waiting).toMatchObject({ ok: false });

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
  function handlers() {
    const registry = new OpenDocRegistry();
    const shown: Array<[number, string | null]> = [];
    const requests: Array<[number, RenameRequest]> = [];
    const { handlers: raw, forgetWindow } = createDocHandlers({
      registry,
      call: (async () => null) as StorageCall,
      focusWindow: () => {
        throw new Error("a rename never focuses a window");
      },
      windowDoc: () => null,
      build: "test-build",
      showDocument: (windowId, docId) => shown.push([windowId, docId]),
      sendRenameRequest: (windowId, request) => {
        requests.push([windowId, request]);
        return true;
      },
    });
    return { raw, forgetWindow, registry, shown, requests };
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

  test("a rename round-trips through the holder", async () => {
    const { raw, registry, requests, forgetWindow } = handlers();
    registry.claim(DOC, B);
    const renamed = raw["doc.rename"](A, { docId: DOC, title: "New" });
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
    forgetWindow(B);
    expect(await pending).toMatchObject({ ok: false });
  });
});
