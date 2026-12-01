/**
 * P4.4c: Trash prompts and forks. Trashing a shared document asks whether
 * to stop sharing; deleting one whose link runs warns that nobody could
 * stop it; a joined one only stops syncing; a stop that can't reach the
 * server keeps the document. A downgrade with offline edits forks them.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  type AskPrompt,
  createShareHandlers,
} from "@/desktop/main/share-handlers";
import type { ShareServiceMain } from "@/desktop/main/share-service";
import {
  shouldFork,
  trackOfflineEdits,
} from "@/lib/platform/desktop/live-share";
import { registerRemoteOrigin } from "@/lib/platform/local-session";
import { LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";

const DOC = "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b";

function setup(
  row: { status: string; owner: boolean } | null,
  options: { answer?: number; stop?: { ok: boolean; code?: string } } = {},
) {
  const registry = new OpenDocRegistry();
  registry.claim(DOC, 1);
  const done: string[] = [];
  const asked: string[] = [];
  const call = async (op: string) => {
    if (op === "getRemote") return row ? { ...row, shareId: "s" } : null;
    if (op === "shareSize")
      return { title: "Q4 plan", docBytes: 1, imageBytes: 0 };
    if (op === "duplicateDoc") return { id: "copy-1" };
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
      return true;
    },
  } as unknown as ShareServiceMain;
  const askPrompt: AskPrompt = async (_windowId, prompt) => {
    asked.push(prompt.message);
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
  });
  return { handlers, done, asked };
}

describe("Trash prompts", () => {
  test("a Local document is trashed without a question", async () => {
    const { handlers, asked } = setup(null);
    expect(
      await handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(asked).toEqual([]);
  });

  test("trashing a shared document asks; Stop sharing stops it first", async () => {
    const stop = setup({ status: "live", owner: true }, { answer: 0 });
    expect(
      await stop.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(stop.asked).toEqual(["Also stop sharing “Q4 plan” for everyone?"]);
    expect(stop.done).toEqual(["stop"]);

    const keep = setup({ status: "live", owner: true }, { answer: 1 });
    expect(
      await keep.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(keep.done).toEqual([]);
  });

  test("a stop that can't reach the server keeps the document out of Trash", async () => {
    const { handlers } = setup(
      { status: "live", owner: true },
      { answer: 0, stop: { ok: false, code: "offline" } },
    );
    expect(
      await handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toMatchObject({
      ok: false,
      error: { code: "offline" },
    });
  });

  test("deleting for good warns that nobody could stop the link; Cancel keeps it", async () => {
    const cancel = setup({ status: "live", owner: true }, { answer: 2 });
    expect(
      await cancel.handlers.beforeLibrary(1, "index.purgeDoc", { id: DOC }),
    ).toMatchObject({
      ok: false,
    });
    expect(cancel.asked).toEqual(["Delete “Q4 plan” for good?"]);
    const keepRunning = setup({ status: "live", owner: true }, { answer: 1 });
    expect(
      await keepRunning.handlers.beforeLibrary(1, "index.purgeDoc", {
        id: DOC,
      }),
    ).toBeNull();
    expect(keepRunning.done).toEqual([]);
    const stopFirst = setup({ status: "live", owner: true }, { answer: 0 });
    expect(
      await stopFirst.handlers.beforeLibrary(1, "index.purgeDoc", { id: DOC }),
    ).toBeNull();
    expect(stopFirst.done).toEqual(["stop"]);
  });

  test("a joined document only stops syncing; a pending one is cancelled; an ended one asks nothing", async () => {
    const joined = setup({ status: "live", owner: false });
    expect(
      await joined.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(joined.done).toEqual(["stopSyncing"]);
    expect(joined.asked).toEqual([]);
    const pending = setup({ status: "pending", owner: true });
    await pending.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC });
    expect(pending.done).toEqual(["cancel"]);
    const ended = setup({ status: "ended", owner: true });
    expect(
      await ended.handlers.beforeLibrary(1, "index.trashDoc", { id: DOC }),
    ).toBeNull();
    expect(ended.asked).toEqual([]);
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
  test("share.fork copies a shared document for its holder only", async () => {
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
