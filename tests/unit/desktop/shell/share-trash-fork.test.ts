/**
 * P4.4c: Trash prompts and forks (#323 review). Trashing a shared document
 * or folder asks once; deleting one whose link runs warns, with Cancel as
 * the quiet default; a folder holding a link only this device can stop
 * can't be deleted; refusals are never retryable and a retried request
 * never asks twice; a stop tells the window holding the document. A fork
 * happens only for a share that turned view-only.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  type AskPrompt,
  createShareHandlers,
  PROMPTED_LIBRARY_CHANNELS,
} from "@/desktop/main/share-handlers";
import type { ShareServiceMain } from "@/desktop/main/share-service";
import { LIBRARY_OPS } from "@/desktop/shared/ipc-contract";
import {
  shouldFork,
  trackOfflineEdits,
} from "@/lib/platform/desktop/live-share";
import { registerRemoteOrigin } from "@/lib/platform/local-session";
import { LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";

const DOC = "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b";

type FolderRow = { docId: string; owner: boolean; title: string };

function setup(
  row: { status: string; owner: boolean } | null,
  options: {
    answer?: number;
    stop?: { ok: boolean; code?: string };
    open?: boolean;
    folder?: FolderRow[];
    cancelled?: boolean;
  } = {},
) {
  const registry = new OpenDocRegistry();
  if (options.open ?? true) registry.claim(DOC, 1);
  const done: string[] = [];
  const asked: string[] = [];
  const defaults: (number | undefined)[] = [];
  const stopped: string[] = [];
  const call = async (op: string) => {
    if (op === "getRemote") return row ? { ...row, shareId: "s" } : null;
    if (op === "shareSize")
      return { title: "Q4 plan", docBytes: 1, imageBytes: 0 };
    if (op === "duplicateDoc") return { id: "copy-1" };
    if (op === "sharesInFolder") return options.folder ?? [];
    throw new Error(op);
  };
  const service = {
    stopSharing: async () => {
      done.push("stop");
      return options.stop ?? { ok: true, value: null };
    },
    stopSyncingHere: async () => {
      done.push("stopSyncing");
      return { ok: true, value: null };
    },
    cancel: async () => {
      done.push("cancel");
      return options.cancelled ?? true;
    },
  } as unknown as ShareServiceMain;
  const askPrompt: AskPrompt = async (_windowId, prompt) => {
    asked.push(prompt.message);
    defaults.push(prompt.defaultId);
    return options.answer ?? 0;
  };
  const handlers = createShareHandlers({
    registry,
    call: call as never,
    service,
    enabled: true,
    protection: () => "os_keychain",
    askConsent: async () => undefined,
    askPrompt,
    notifyStopped: (docId) => stopped.push(docId),
  });
  return { handlers, done, asked, defaults, stopped };
}

describe("Trash prompts", () => {
  test("only the prompted channels are looked at; each of them is", async () => {
    const shared = { status: "live", owner: true };
    for (const channel of Object.keys(LIBRARY_OPS)) {
      const { handlers, asked } = setup(shared, {
        answer: 1,
        open: false,
        folder: [{ docId: DOC, owner: true, title: "Q4 plan" }],
      });
      await handlers.beforeLibrary(1, channel, { id: DOC });
      expect(asked.length > 0).toBe(PROMPTED_LIBRARY_CHANNELS.has(channel));
    }
    for (const channel of PROMPTED_LIBRARY_CHANNELS)
      expect(Object.keys(LIBRARY_OPS)).toContain(channel);
  });

  test("a Local document is trashed without a question", async () => {
    const { handlers, asked } = setup(null);
    expect(
      await handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(asked).toEqual([]);
  });

  test("trashing a shared document asks, safe default; Stop sharing stops it and tells its window", async () => {
    const stop = setup({ status: "live", owner: true }, { answer: 0 });
    expect(
      await stop.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(stop.asked).toEqual(["Also stop sharing “Q4 plan” for everyone?"]);
    expect(stop.defaults).toEqual([1]);
    expect(stop.done).toEqual(["stop"]);
    expect(stop.stopped).toEqual([DOC]);

    const keep = setup({ status: "live", owner: true }, { answer: 1 });
    expect(
      await keep.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(keep.done).toEqual([]);
  });

  test("a stop that can't reach the server is refused for good, and a retry never asks again", async () => {
    const { handlers, asked } = setup(
      { status: "live", owner: true },
      { answer: 0, stop: { ok: false, code: "offline" } },
    );
    for (let retry = 0; retry < 5; retry++)
      expect(
        await handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
      ).toMatchObject({
        ok: false,
        error: { code: "share_unreachable", retryable: false },
      });
    // One question, one explanation, whatever the retries.
    expect(asked).toEqual([
      "Also stop sharing “Q4 plan” for everyone?",
      "Connect to stop sharing.",
    ]);
  });

  test("deleting for good: refused while open before anything stops; Cancel (the default) is quiet", async () => {
    const opened = setup({ status: "live", owner: true }, { answer: 0 });
    expect(
      await opened.handlers.beforeLibrary(1, "index.purgeDoc", { id: DOC }),
    ).toMatchObject({ ok: false, error: { code: "document_open" } });
    expect(opened.done).toEqual([]);

    const cancel = setup(
      { status: "live", owner: true },
      { answer: 2, open: false },
    );
    expect(
      await cancel.handlers.beforeLibrary(1, "index.purgeDoc", { id: DOC }),
    ).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(cancel.asked).toEqual(["Delete “Q4 plan” for good?"]);
    expect(cancel.defaults).toEqual([2]);

    const keepRunning = setup(
      { status: "live", owner: true },
      { answer: 1, open: false },
    );
    expect(
      await keepRunning.handlers.beforeLibrary(1, "index.purgeDoc", {
        id: DOC,
      }),
    ).toBeNull();
    expect(keepRunning.done).toEqual([]);

    const stopFirst = setup(
      { status: "live", owner: true },
      { answer: 0, open: false },
    );
    expect(
      await stopFirst.handlers.beforeLibrary(1, "index.purgeDoc", { id: DOC }),
    ).toBeNull();
    expect(stopFirst.done).toEqual(["stop"]);
  });

  test("joined, pending and ended documents", async () => {
    const joined = setup({ status: "live", owner: false });
    expect(
      await joined.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(joined.done).toEqual(["stopSyncing"]);
    expect(joined.stopped).toEqual([DOC]);
    expect(joined.asked).toEqual([]);

    const pending = setup({ status: "pending", owner: true });
    expect(
      await pending.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(pending.done).toEqual(["cancel"]);
    const stuck = setup(
      { status: "pending", owner: true },
      { cancelled: false },
    );
    expect(
      await stuck.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toMatchObject({ ok: false, error: { code: "share_unreachable" } });

    const ended = setup({ status: "ended", owner: true });
    expect(
      await ended.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(ended.asked).toEqual([]);
  });

  test("a folder asks once, leaves joined documents, and can't be deleted while a link inside runs", async () => {
    const folder: FolderRow[] = [
      { docId: "a", owner: true, title: "A" },
      { docId: "b", owner: true, title: "B" },
      { docId: "c", owner: false, title: "C" },
    ];
    const trash = setup(null, { answer: 0, folder });
    expect(
      await trash.handlers.beforeLibrary(1, "index.trashFolder", { id: "f" }),
    ).toBeNull();
    expect(trash.asked).toEqual([
      "Also stop sharing the 2 shared documents in this folder for everyone?",
    ]);
    expect(trash.done).toEqual(["stopSyncing", "stop", "stop"]);

    const purge = setup(null, { folder });
    expect(
      await purge.handlers.beforeLibrary(1, "index.purgeFolder", { id: "f" }),
    ).toMatchObject({
      ok: false,
      error: { code: "live_share", retryable: false },
    });
    const joinedOnly = setup(null, { folder: [folder[2] as FolderRow] });
    expect(
      await joinedOnly.handlers.beforeLibrary(1, "index.purgeFolder", {
        id: "f",
      }),
    ).toBeNull();
  });

  test("other library calls pass untouched", async () => {
    const { handlers, asked } = setup({ status: "live", owner: true });
    expect(
      await handlers.beforeLibrary(1, "index.renameFolder", { id: DOC }),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("fork on downgrade", () => {
  test("share.fork copies only a view-only share, for its holder only", async () => {
    const live = setup({ status: "live", owner: true });
    expect(await live.handlers.fork(1, { docId: DOC })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    const { handlers } = setup({ status: "view_only", owner: false });
    expect(await handlers.fork(1, { docId: DOC })).toEqual({
      ok: true,
      value: { id: "copy-1" },
    });
    expect(await handlers.fork(2, { docId: DOC })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });

  test("only a turn to view-only with offline edits forks", () => {
    const live: SyncState = { kind: "live", connection: "online", attempt: 0 };
    const view: SyncState = { kind: "view_only", forkedEdits: false };
    expect(shouldFork(live, view, true)).toBe(true);
    expect(shouldFork(live, view, false)).toBe(false);
    expect(shouldFork(view, view, true)).toBe(false);
    expect(
      shouldFork(live, { kind: "ended", reason: "link_reset" }, true),
    ).toBe(false);
    expect(shouldFork(LOCAL, view, true)).toBe(true);
  });

  test("edits count as offline only when typed while not online, never remote ones", () => {
    const doc = new Y.Doc();
    let online = true;
    const edits = trackOfflineEdits(doc, () => online);
    doc.getText("t").insert(0, "online");
    expect(edits.dirty()).toBe(false);
    online = false;
    const provider = {};
    registerRemoteOrigin(provider);
    doc.transact(() => doc.getText("t").insert(0, "remote"), provider);
    expect(edits.dirty()).toBe(false);
    doc.getText("t").insert(0, "offline");
    expect(edits.dirty()).toBe(true);
    edits.clear();
    expect(edits.dirty()).toBe(false);
    edits.stop();
    doc.getText("t").insert(0, "after stop");
    expect(edits.dirty()).toBe(false);
  });
});
