/**
 * DesktopRoot's dev-bridge retry (a reload's `load` may reach the storage
 * host before the old connection's close has released the document), and
 * the library's rename through the session (G4).
 */
import { describe, expect, it } from "bun:test";

import {
  renameThroughSession,
  reportLibraryError,
  retryWhileReleasing,
} from "@/components/desktop/desktop-root";
import { getNotice } from "@/lib/announce";
import {
  describeDoc,
  setTitleText,
  titleText,
} from "@/lib/platform/desktop/doc-title";
import type { DocStoreError } from "@/lib/platform/doc-store";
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
    } finally {
      console.warn = warn;
    }
  });
});
