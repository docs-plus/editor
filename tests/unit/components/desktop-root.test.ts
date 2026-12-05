/**
 * DesktopRoot's dev-bridge retry (a reload's `load` may reach the storage
 * host before the old connection's close has released the document), and
 * the library's rename through the session (G4), forwarded to the window
 * that holds the document when another window renames it.
 */
import { describe, expect, it } from "bun:test";

import {
  answerRenameRequests,
  renameAcrossWindows,
  renameThroughSession,
  reportLibraryError,
  retryWhileReleasing,
} from "@/components/desktop/desktop-root";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { getNotice } from "@/lib/announce";
import type { DocStoreError } from "@/lib/platform/doc-store";
import { describeDoc, setTitleText, titleText } from "@/lib/platform/doc-title";
import { createLocalSession } from "@/lib/platform/local-session";
import {
  MemoryDocLibrary,
  MemoryDocStore,
} from "@/lib/platform/memory-doc-store";

const noWait = () => Promise.resolve();

describe("retryWhileReleasing", () => {
  it("loads once the old connection lets go", async () => {
    const library = new MemoryDocLibrary();
    const old = new MemoryDocStore({ library });
    await old.load("doc");
    const waits: number[] = [];
    const store = retryWhileReleasing(
      new MemoryDocStore({ library }),
      async (ms) => {
        waits.push(ms);
        if (waits.length === 2) await old.close("doc");
      },
    );

    const loaded = await store.load("doc");
    expect(loaded.maxSeq).toBe(0);
    expect(waits).toEqual([100, 100]);
  });

  it("gives up after five tries, about half a second", async () => {
    const library = new MemoryDocLibrary();
    await new MemoryDocStore({ library }).load("doc");
    let waits = 0;
    const store = retryWhileReleasing(
      new MemoryDocStore({ library }),
      async () => {
        waits++;
      },
    );
    const error = await store.load("doc").catch((e: unknown) => e);
    expect((error as DocStoreError).code).toBe("already_open");
    expect(waits).toBe(4);
  });

  it("never retries other errors, and passes the rest through", async () => {
    const inner = new MemoryDocStore();
    inner.failNext("load", "corrupt");
    const store = retryWhileReleasing(inner, noWait);
    expect(
      ((await store.load("doc").catch((e: unknown) => e)) as DocStoreError)
        .code,
    ).toBe("corrupt");
    await store.load("doc");
    expect(
      await store.append("doc", {
        origin: "local",
        update: new Uint8Array([0, 0]),
      }),
    ).toBe(1);
  });
});

describe("renameThroughSession (G4)", () => {
  const scheduleIdle = () => {};

  it("renames a closed document by editing its title heading", async () => {
    const library = new MemoryDocLibrary();
    library.createDoc("doc");
    const session = createLocalSession({
      store: new MemoryDocStore({ library }),
      describe: describeDoc,
      scheduleIdle,
    });
    await renameThroughSession(session, setTitleText)("doc", "Q4 plan");
    expect(library.titleOf("doc")).toBe("Q4 plan");
  });

  it("edits the copy this window already has open", async () => {
    const library = new MemoryDocLibrary();
    library.createDoc("doc");
    const session = createLocalSession({
      store: new MemoryDocStore({ library }),
      describe: describeDoc,
      scheduleIdle,
    });
    const open = session.open("doc");
    await renameThroughSession(session, setTitleText)("doc", "Renamed");
    // The same Y.Doc: an editor bound to it shows the new title.
    expect(titleText(open.doc)).toBe("Renamed");
    expect(library.titleOf("doc")).toBe("Renamed");
    open.release();
  });

  it("refuses a join that hasn't synced: its title is still coming (#440)", async () => {
    const library = new MemoryDocLibrary();
    library.createDoc("doc");
    const session = createLocalSession({
      store: new MemoryDocStore({ library }),
      describe: describeDoc,
      scheduleIdle,
      awaitsFirstSync: async () => true,
    });
    const error = await renameThroughSession(session, setTitleText)(
      "doc",
      "Mine",
    ).catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("awaiting_first_sync");
    // Nothing was written: no title heading of its own.
    const open = session.open("doc");
    expect(open.doc.getXmlFragment("default").length).toBe(0);
    open.release();
    expect(library.titleOf("doc")).toBeNull();
  });

  it("fails with the store's code when another window holds it", async () => {
    const library = new MemoryDocLibrary();
    await new MemoryDocStore({ library }).load("doc");
    const session = createLocalSession({
      store: new MemoryDocStore({ library }),
      describe: describeDoc,
      scheduleIdle,
    });
    const error = await renameThroughSession(session, setTitleText)(
      "doc",
      "X",
    ).catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("already_open");
  });
});

describe("reportLibraryError", () => {
  it("tells the person a change wasn't saved, without the code", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      reportLibraryError({ code: "rate_limited" }, "createDoc");
      expect(getNotice()?.text).toBe(
        "Couldn't save that change to your library. Try again in a moment.",
      );
      reportLibraryError({ code: "library_unavailable" }, "reload");
      expect(getNotice()?.text).toContain("Couldn't update the library");
      expect(getNotice()?.text).not.toContain("library_unavailable");
      reportLibraryError({ code: "awaiting_first_sync" }, "rename");
      expect(getNotice()?.text).toBe(
        "This live document hasn't arrived yet. Rename it once it opens.",
      );
    } finally {
      console.warn = warn;
    }
  });
});

describe("renames across windows", () => {
  function bridge(answers: Record<string, unknown>) {
    const sent: Array<{ channel: string; args: unknown }> = [];
    const listeners = new Map<string, (payload: unknown) => unknown>();
    const fake = {
      build: "test",
      invoke: async (channel: string, args: unknown) => {
        sent.push({ channel, args });
        return answers[channel] ?? { ok: true, value: null };
      },
      on: (channel: string, listener: (payload: unknown) => unknown) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    } as unknown as TinydocyBridge;
    return { fake, sent, listeners };
  }

  it("renames here when main didn't forward it", async () => {
    const { fake } = bridge({
      "doc.rename": { ok: true, value: { forwarded: false } },
    });
    const here: Array<[string, string]> = [];
    await renameAcrossWindows(fake, async (id, title) => {
      here.push([id, title]);
    })("doc", "New");
    expect(here).toEqual([["doc", "New"]]);
  });

  it("leaves it to the holder when main forwarded it, and reports a refusal", async () => {
    const forwarded = bridge({
      "doc.rename": { ok: true, value: { forwarded: true } },
    });
    const here: string[] = [];
    await renameAcrossWindows(forwarded.fake, async (id) => {
      here.push(id);
    })("doc", "New");
    expect(here).toEqual([]);

    const refused = bridge({
      "doc.rename": {
        ok: false,
        error: { code: "library_unavailable", retryable: true },
      },
    });
    const error = await renameAcrossWindows(refused.fake, async () => {})(
      "doc",
      "New",
    ).catch((e) => e);
    expect((error as { code: string }).code).toBe("library_unavailable");
  });

  it("a late rename keeps the new title and says it may take a moment", async () => {
    const { fake } = bridge({
      "doc.rename": { ok: true, value: { forwarded: true, late: true } },
    });
    const here: string[] = [];
    await renameAcrossWindows(fake, async (id) => {
      here.push(id);
    })("doc", "New");
    expect(here).toEqual([]);
    expect(getNotice()?.text).toBe("Rename may take a moment.");
  });

  it("the holder's answer failing (main gone) doesn't throw", async () => {
    const { fake, listeners } = bridge({});
    (fake as unknown as { invoke: () => Promise<never> }).invoke = () =>
      Promise.reject(new Error("main gone"));
    answerRenameRequests(fake, async () => {});
    await expect(
      Promise.resolve(
        listeners.get("doc.renameRequested")?.({
          requestId: 1,
          docId: "doc",
          title: "New",
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("the holder renames through its session and answers main", async () => {
    const { fake, sent, listeners } = bridge({});
    const off = answerRenameRequests(fake, async (id, title) => {
      if (title === "bad")
        throw Object.assign(new Error("ro"), { code: "library_read_only" });
      expect(id).toBe("doc");
    });
    const request = listeners.get("doc.renameRequested");
    await request?.({ requestId: 4, docId: "doc", title: "New" });
    await request?.({ requestId: 5, docId: "doc", title: "bad" });
    expect(sent).toEqual([
      { channel: "doc.renamed", args: { requestId: 4, ok: true } },
      {
        channel: "doc.renamed",
        args: { requestId: 5, ok: false, code: "library_read_only" },
      },
    ]);
    off();
    expect(listeners.has("doc.renameRequested")).toBe(false);
  });
});
