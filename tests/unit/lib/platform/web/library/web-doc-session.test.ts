/**
 * The web library's writer lease (web library §4, W3): one writer tab per
 * document over Web Locks, live mirrors over BroadcastChannel, Edit here,
 * steal after the timeout, automatic promotion with rescue, bfcache
 * release, and the no-locks fallback. Several "tabs" share one fake
 * browser (fake-indexeddb, a fake lock manager and channel hub).
 */
import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import type { Clock } from "@/lib/platform/batcher";
import type { DocHandle } from "@/lib/platform/doc-session";
import type { DocStore } from "@/lib/platform/doc-store";
import type { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import {
  createUnloadJournal,
  type UnloadJournal,
} from "@/lib/platform/web/library/unload-journal";
import {
  createWebDocSession,
  type WebDocSession,
  type WebDocSessionTestHooks,
} from "@/lib/platform/web/library/web-doc-session";
import { docLockName } from "@/lib/platform/web/library/web-lease";
import { createFakeLibrary } from "@/tests/helpers/fake-idb";
import { memoryStorage } from "@/tests/helpers/memory-storage";
import {
  FakeChannelHub,
  FakeLifecycle,
  FakeLocks,
} from "@/tests/helpers/web-lease-fakes";

/** Waits in real time: IndexedDB and lock grants settle on their own. */
async function until(check: () => boolean, what = "condition"): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  if (!check()) throw new Error(`timed out waiting for ${what}`);
}

type Browser = Awaited<ReturnType<typeof createFakeBrowserLibrary>>;

async function createFakeBrowserLibrary() {
  const library = await createFakeLibrary();
  await library.createDoc("doc", 0);
  return {
    library,
    locks: new FakeLocks(),
    hub: new FakeChannelHub(),
  };
}

type Tab = {
  session: WebDocSession;
  lifecycle: FakeLifecycle;
  hooks: WebDocSessionTestHooks;
  store: DocStore;
  /** Makes this tab's appends hang (its writes never reach disk). */
  blockWrites(): void;
  open(): DocHandle;
};

const sessions: WebDocSession[] = [];
/** Lets every blocked append through, so `dispose` can finish. */
const unblockers: (() => void)[] = [];
const libraries: { dispose(): Promise<void> }[] = [];

afterEach(async () => {
  for (const unblock of unblockers.splice(0)) unblock();
  await Promise.allSettled(sessions.splice(0).map((s) => s.dispose()));
  await Promise.allSettled(libraries.splice(0).map((l) => l.dispose()));
});

function openTab(
  browser: Browser,
  options: {
    locks?: boolean;
    visible?: boolean;
    journal?: UnloadJournal;
    setTitle?: (doc: Y.Doc, title: string) => void;
    clock?: Clock;
    awaitsFirstSync?: (docId: string) => Promise<boolean>;
  } = {},
): Tab {
  const lifecycle = new FakeLifecycle();
  lifecycle.visible = options.visible ?? true;
  const hooks: WebDocSessionTestHooks = {};
  const inner = browser.library.connect();
  let gate: Promise<void> | null = null;
  const store: DocStore = {
    load: (id) => inner.load(id),
    append: async (id, record) => {
      if (gate) await gate;
      return inner.append(id, record);
    },
    compact: (id, state, upTo) => inner.compact(id, state, upTo),
    close: (id) => inner.close(id),
    flush: () => inner.flush(),
  };
  const session = createWebDocSession({
    store,
    locks: options.locks === false ? null : browser.locks,
    channels: browser.hub.factory,
    lifecycle,
    handoffTimeoutMs: 40,
    scheduleIdle: (fn) => setTimeout(fn, 0),
    testHooks: hooks,
    journal: options.journal,
    setTitle: options.setTitle,
    clock: options.clock,
    awaitsFirstSync: options.awaitsFirstSync,
  });
  sessions.push(session);
  return {
    session,
    lifecycle,
    hooks,
    store,
    blockWrites: () => {
      gate = new Promise((resolve) => unblockers.push(resolve));
    },
    open: () => session.open("doc"),
  };
}

const text = (handle: DocHandle) => handle.doc.getText("t").toString();
const type = (handle: DocHandle, value: string) =>
  handle.doc.getText("t").insert(handle.doc.getText("t").length, value);

/** What storage holds for "doc", read by a fresh connection. */
async function stored(browser: Browser): Promise<string> {
  const reader = browser.library.connect() as IdbDocStore;
  const loaded = await reader.load("doc");
  await reader.close("doc");
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const update of loaded.updates) Y.applyUpdate(doc, update);
  return doc.getText("t").toString();
}

async function browserWithCleanup(): Promise<Browser> {
  const browser = await createFakeBrowserLibrary();
  libraries.push(browser.library);
  return browser;
}

const role = (tab: Tab) => tab.session.lease("doc")?.getState().role;
const notice = (tab: Tab) => tab.session.lease("doc")?.getState().notice;

describe("web doc session: writer and mirrors", () => {
  it("makes the first tab the writer and the second a live, read-only mirror", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const writer = a.open();
    await until(() => writer.getState().ready, "writer ready");
    expect(role(a)).toBe("writer");
    expect(writer.getState().readOnlyReason).toBeNull();
    type(writer, "hello");
    await writer.flush();

    const b = openTab(browser);
    const mirror = b.open();
    await until(() => mirror.getState().ready, "mirror ready");
    expect(role(b)).toBe("mirror");
    expect(notice(b)).toBe("open_elsewhere");
    expect(mirror.getState().readOnlyReason).toBe("open_elsewhere");
    expect(text(mirror)).toBe("hello");

    type(writer, " world");
    await until(() => text(mirror) === "hello world", "live update");
  });

  it("catches a mirror up on what the writer hasn't saved yet (hello → diff)", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const writer = a.open();
    await until(() => writer.getState().ready);
    a.blockWrites();
    type(writer, "unsaved");

    const b = openTab(browser);
    const mirror = b.open();
    await until(() => text(mirror) === "unsaved", "diff from writer");
    expect(await stored(browser)).toBe("");
  });

  it("hands over on Edit here, and both tabs' edits are saved", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    type(first, "from A.");

    const b = openTab(browser);
    const second = b.open();
    await until(() => second.getState().ready);
    b.session.lease("doc")?.editHere();
    expect(notice(b)).toBe("asking");

    await until(() => role(b) === "writer", "B writes");
    expect(notice(b)).toBe("editing_here");
    expect(second.getState().readOnlyReason).toBeNull();
    await until(() => role(a) === "mirror", "A mirrors");
    expect(first.getState().readOnlyReason).toBe("open_elsewhere");

    type(second, " from B.");
    await until(() => text(first) === "from A. from B.", "A follows B");
    await second.flush();
    expect(await stored(browser)).toBe("from A. from B.");
  });

  it("offers Edit here anyway after the timeout, steals, and loses nothing", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    a.hooks.ignoreHandoff = true;
    a.blockWrites();
    type(first, "queued in A");

    const b = openTab(browser);
    const second = b.open();
    await until(() => text(second) === "queued in A");
    b.session.lease("doc")?.editHere();
    await until(() => notice(b) === "unanswered", "timeout");
    expect(role(b)).toBe("mirror");

    b.session.lease("doc")?.editHereAnyway();
    await until(() => role(b) === "writer", "B steals");
    await until(() => notice(a) === "moved", "A told");
    expect(role(a)).toBe("mirror");
    expect(first.getState().readOnlyReason).toBe("open_elsewhere");

    // A's writes never reached disk; B appended them.
    await second.flush();
    expect(await stored(browser)).toBe("queued in A");
  });

  it("Cancel on the unanswered banner goes back to the mirror banner", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    a.hooks.ignoreHandoff = true;
    const b = openTab(browser);
    b.open();
    await until(() => role(b) === "mirror");
    b.session.lease("doc")?.editHere();
    await until(() => notice(b) === "unanswered");
    b.session.lease("doc")?.cancel();
    expect(notice(b)).toBe("open_elsewhere");
  });
});

describe("web doc session: promotion", () => {
  it("promotes a visible mirror when the writer crashes and rescues its unsaved edits", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    type(first, "saved.");
    await first.flush();

    const b = openTab(browser);
    const second = b.open();
    await until(() => second.getState().ready);

    a.blockWrites();
    type(first, " unsaved.");
    await until(() => text(second) === "saved. unsaved.");
    expect(await stored(browser)).toBe("saved.");

    // The tab dies: the browser frees its lock.
    browser.locks.crash(docLockName("doc"));
    await until(() => role(b) === "writer", "B promoted");
    expect(notice(b)).toBe("promoted");
    expect(second.getState().readOnlyReason).toBeNull();
    await second.flush();
    expect(await stored(browser)).toBe("saved. unsaved.");
  });

  it("promotes a mirror when the writer releases the document", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    const b = openTab(browser);
    b.open();
    await until(() => role(b) === "mirror");
    await a.session.dispose();
    await until(() => role(b) === "writer");
  });

  it("queues only while visible", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    const b = openTab(browser, { visible: false });
    b.open();
    await until(() => role(b) === "mirror");

    browser.locks.crash(docLockName("doc"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(role(b)).toBe("mirror");

    b.lifecycle.setVisible(true);
    await until(() => role(b) === "writer", "promoted once visible");
  });

  it("a hidden mirror leaves the line, so the visible one is promoted", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    const b = openTab(browser);
    b.open();
    await until(() => role(b) === "mirror");
    const c = openTab(browser);
    c.open();
    await until(() => role(c) === "mirror");

    b.lifecycle.setVisible(false);
    browser.locks.crash(docLockName("doc"));
    await until(() => role(c) === "writer");
    expect(role(b)).toBe("mirror");
  });
});

describe("web doc session: bfcache", () => {
  it("releases the lock in pagehide and takes it back on pageshow", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    type(first, "before");

    a.lifecycle.pageHide();
    expect(role(a)).toBe("mirror");
    expect(first.getState().readOnlyReason).toBe("open_elsewhere");
    await until(() => !browser.locks.isHeld(docLockName("doc")), "released");

    a.lifecycle.pageShow(true);
    await until(() => role(a) === "writer", "writer again");
    expect(first.getState().readOnlyReason).toBeNull();
    type(first, " after");
    await first.flush();
    expect(await stored(browser)).toBe("before after");
  });

  it("mirrors on pageshow when another tab took the lock meanwhile", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    a.lifecycle.pageHide();

    const b = openTab(browser);
    const second = b.open();
    await until(() => role(b) === "writer");
    type(second, "B wrote");
    a.lifecycle.pageShow(true);
    await until(() => text(first) === "B wrote", "A catches up");
    expect(role(a)).toBe("mirror");
  });
});

describe("web doc session: no Web Locks", () => {
  it("makes every tab a writer, keeps both tabs' edits, and says so once", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser, { locks: false });
    const b = openTab(browser, { locks: false });
    const first = a.open();
    const second = b.open();
    await until(() => first.getState().ready && second.getState().ready);
    expect(role(a)).toBe("solo");
    expect(role(b)).toBe("solo");
    expect(notice(a)).toBe("no_locks");
    expect(first.getState().readOnlyReason).toBeNull();

    type(first, "A");
    type(second, "B");
    await Promise.all([first.flush(), second.flush()]);
    const saved = await stored(browser);
    expect(saved).toContain("A");
    expect(saved).toContain("B");

    a.session.lease("doc")?.dismiss();
    expect(notice(a)).toBeNull();
  });
});

describe("web doc session: flush requests", () => {
  it("asks the writer in another tab to save, and times out without one", async () => {
    const browser = await browserWithCleanup();
    const a = openTab(browser);
    const first = a.open();
    await until(() => first.getState().ready);
    type(first, "x");
    const b = openTab(browser);
    expect(await b.session.requestFlush("doc", 500)).toBe(true);
    expect(await stored(browser)).toBe("x");
    expect(await b.session.requestFlush("other", 20)).toBe(false);
  });
});

describe("web doc session: rename (G4)", () => {
  const setTitle = (doc: Y.Doc, title: string) => {
    const text = doc.getText("title");
    text.delete(0, text.length);
    text.insert(0, title);
  };

  function tabWithTitles(browser: Browser) {
    const session = createWebDocSession({
      store: browser.library.connect(),
      locks: browser.locks,
      channels: browser.hub.factory,
      lifecycle: new FakeLifecycle(),
      scheduleIdle: (fn) => setTimeout(fn, 0),
      setTitle,
    });
    sessions.push(session);
    return session;
  }

  it("renames a closed document by opening it here", async () => {
    const browser = await browserWithCleanup();
    const session = tabWithTitles(browser);
    await session.rename("doc", "Renamed");
    const reader = browser.library.connect() as IdbDocStore;
    const loaded = await reader.load("doc");
    const doc = new Y.Doc();
    for (const update of loaded.updates) Y.applyUpdate(doc, update);
    if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
    expect(doc.getText("title").toString()).toBe("Renamed");
  });

  it("asks the writer tab to rename a document it edits", async () => {
    const browser = await browserWithCleanup();
    const writer = tabWithTitles(browser);
    const handle = writer.open("doc");
    await until(() => handle.getState().ready);
    const other = tabWithTitles(browser);
    await other.rename("doc", "From the sidebar");
    await until(
      () => handle.doc.getText("title").toString() === "From the sidebar",
      "writer renamed",
    );
  });
});

describe("web doc session: unload journal (#479)", () => {
  const title = (handle: DocHandle) => handle.doc.getText("title").toString();
  const setTitle = (doc: Y.Doc, value: string) => {
    const text = doc.getText("title");
    text.delete(0, text.length);
    text.insert(0, value);
  };

  /** What storage holds of the "title" text. */
  async function storedTitle(browser: Browser): Promise<string> {
    const reader = browser.library.connect() as IdbDocStore;
    const loaded = await reader.load("doc");
    await reader.close("doc");
    const doc = new Y.Doc();
    if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
    for (const update of loaded.updates) Y.applyUpdate(doc, update);
    return doc.getText("title").toString();
  }

  it("keeps a rename whose append the unloading page cut off", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    const page = () =>
      openTab(browser, {
        journal: createUnloadJournal(storage, "lib"),
        setTitle,
      });
    const a = page();
    const editor = a.open();
    await until(() => editor.getState().ready);
    setTitle(editor.doc, "Draft");
    await editor.flush();

    // The sidebar renames; the page reloads before the append commits.
    a.blockWrites();
    void a.session.rename("doc", "Final");
    await until(() => title(editor) === "Final", "renamed");
    a.lifecycle.pageHide();
    expect(await storedTitle(browser)).toBe("Draft");

    // The reloaded page.
    const b = page();
    const reloaded = b.open();
    await until(
      () => reloaded.getState().ready && role(b) === "writer",
      "writer",
    );
    expect(title(reloaded)).toBe("Final");
    await reloaded.flush();
    expect(await storedTitle(browser)).toBe("Final");
    await until(() => storage.values.size === 0, "journal cleared");
  });

  it("journals nothing when every edit is saved", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    const a = openTab(browser, {
      journal: createUnloadJournal(storage, "lib"),
    });
    const handle = a.open();
    await until(() => handle.getState().ready);
    type(handle, "saved");
    await handle.flush();
    a.lifecycle.pageHide();
    expect(storage.values.size).toBe(0);
  });

  it("drops an entry storage already has, and appends nothing", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    const a = openTab(browser, {
      journal: createUnloadJournal(storage, "lib"),
    });
    const first = a.open();
    await until(() => first.getState().ready);
    type(first, "x");
    a.lifecycle.pageHide();
    // The append committed after all.
    await until(() => !a.session.hasUnsaved(), "saved");
    expect(storage.values.size).toBe(1);
    const rows = (await a.store.load("doc")).updates.length;

    const b = openTab(browser, {
      journal: createUnloadJournal(storage, "lib"),
    });
    const second = b.open();
    await until(() => second.getState().ready && role(b) === "writer");
    expect(text(second)).toBe("x");
    expect(storage.values.size).toBe(0);
    await second.flush();
    expect((await b.store.load("doc")).updates.length).toBe(rows);
  });
});

describe("web doc session: unload journal recovery (#479 review)", () => {
  const title = (doc: Y.Doc) => doc.getText("title").toString();
  const setTitle = (doc: Y.Doc, value: string) => {
    const text = doc.getText("title");
    text.delete(0, text.length);
    text.insert(0, value);
  };

  async function storedTitle(browser: Browser): Promise<string> {
    const reader = browser.library.connect() as IdbDocStore;
    const loaded = await reader.load("doc");
    await reader.close("doc");
    const doc = new Y.Doc();
    if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
    for (const update of loaded.updates) Y.applyUpdate(doc, update);
    return title(doc);
  }

  it("stores a rename at start though nobody opens the document again", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    const page = () =>
      openTab(browser, {
        journal: createUnloadJournal(storage, "lib"),
        setTitle,
      });
    const a = page();
    const editor = a.open();
    await until(() => editor.getState().ready);
    setTitle(editor.doc, "Draft");
    await editor.flush();
    a.blockWrites();
    void a.session.rename("doc", "Final");
    await until(() => title(editor.doc) === "Final", "renamed");
    a.lifecycle.pageHide();

    await until(() => !browser.locks.isHeld(docLockName("doc")), "released");

    // The reloaded page opens another document; this one only at start.
    const b = page();
    await b.session.recoverJournaled(() => true);
    expect(await storedTitle(browser)).toBe("Final");
    await until(() => storage.values.size === 0, "journal cleared");
  });

  it("drops the entries of documents the library doesn't have", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    const journal = createUnloadJournal(storage, "lib");
    journal.write("purged", Y.encodeStateAsUpdate(new Y.Doc()));
    const tab = openTab(browser, { journal });
    await tab.session.recoverJournaled((id) => id === "doc");
    expect(journal.ids()).toEqual([]);
    expect(tab.session.lease("purged")).toBeNull();
  });

  it("journals a released document that is still closing", async () => {
    const browser = await browserWithCleanup();
    const storage = memoryStorage();
    // Real time, a hundred times faster: release closes after 10 ms.
    const fast: Clock = {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms / 100),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const a = openTab(browser, {
      journal: createUnloadJournal(storage, "lib"),
      clock: fast,
    });
    const handle = a.open();
    await until(() => handle.getState().ready);
    a.blockWrites();
    type(handle, "closing");
    handle.release();
    // Closing: out of the open documents, its last save in flight.
    await until(() => a.session.lease("doc") === null, "closing");
    a.lifecycle.pageHide();
    expect(storage.values.size).toBe(1);

    // The dead page's lock goes with it: the next page writes alone.
    const b = openTab(browser, {
      journal: createUnloadJournal(storage, "lib"),
      locks: false,
    });
    await b.session.recoverJournaled(() => true);
    expect(await stored(browser)).toBe("closing");
  });
});

describe("web doc session: reopening", () => {
  it("writes again when reopened while the last session still closes", async () => {
    const browser = await browserWithCleanup();
    // Real time, a hundred times faster: release closes after 10 ms.
    const fast = {
      now: () => Date.now(),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms / 100),
      clearTimeout: (handle: unknown) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const session = createWebDocSession({
      store: browser.library.connect(),
      locks: browser.locks,
      channels: browser.hub.factory,
      lifecycle: new FakeLifecycle(),
      clock: fast,
      scheduleIdle: (fn) => setTimeout(fn, 0),
    });
    sessions.push(session);
    const first = session.open("doc");
    await until(() => first.getState().ready);
    first.doc.getText("t").insert(0, "x");
    first.release();
    // The close has started (lock still held, flush in flight)…
    await new Promise((resolve) => setTimeout(resolve, 15));
    const again = session.open("doc");
    await until(() => again.getState().ready, "reopened");
    // …and the reopen waited for it instead of mirroring itself.
    expect(session.lease("doc")?.getState().role).toBe("writer");
    expect(again.getState().readOnlyReason).toBeNull();
    expect(again.doc.getText("t").toString()).toBe("x");
  });
});

describe("web doc session: stored states (image refs, W11)", () => {
  it("shows the writer each stored state, at open and compaction, and never a mirror", async () => {
    const browser = await browserWithCleanup();
    const seen: string[] = [];
    const ran: string[] = [];
    const make = (name: string) => {
      const session = createWebDocSession({
        store: browser.library.connect(),
        locks: browser.locks,
        channels: browser.hub.factory,
        lifecycle: new FakeLifecycle(),
        scheduleIdle: (fn) => setTimeout(fn, 0),
        onStoredState: (_docId, doc) => {
          const text = doc.getText("t").toString();
          seen.push(`${name}:${text}`);
          return () => {
            ran.push(`${name}:${text}`);
          };
        },
      });
      sessions.push(session);
      return session;
    };
    const writer = make("A");
    const handle = writer.open("doc");
    await until(() => handle.getState().ready);
    await until(() => ran.includes("A:"), "open step ran");

    const mirror = make("B").open("doc");
    await until(() => mirror.getState().ready);

    // A mirror never sees one: the writer owns the references.
    expect(seen.some((entry) => entry.startsWith("B:"))).toBe(false);

    handle.doc.getText("t").insert(0, "img");
    handle.release();
    await until(() => ran.includes("A:img"), "compaction step ran");
    // Promoted once A is gone, B now writes and sees the stored state.
    await until(() => ran.includes("B:img"), "promoted writer's step ran");
  });
});

describe("live documents (W10)", () => {
  it("a join's writer is ready but not authoritative until its first sync", async () => {
    const browser = await createFakeBrowserLibrary();
    libraries.push(browser.library);
    const tab = openTab(browser, { awaitsFirstSync: async () => true });
    const handle = tab.open();
    await until(() => handle.getState().ready, "ready");
    expect(handle.getState().authoritative).toBe(false);
    tab.session.markSynced?.("doc");
    expect(handle.getState().authoritative).toBe(true);
  });

  it("a first sync that came before the lock is remembered", async () => {
    const browser = await createFakeBrowserLibrary();
    libraries.push(browser.library);
    let answer: ((value: boolean) => void) | null = null;
    const tab = openTab(browser, {
      awaitsFirstSync: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const handle = tab.open();
    // The share's first update lands while the writer still asks.
    await until(() => answer !== null, "asked");
    tab.session.markSynced?.("doc");
    if (!answer) throw new Error("not asked");
    (answer as (value: boolean) => void)(true);
    await until(() => handle.getState().ready, "ready");
    expect(handle.getState().authoritative).toBe(true);
  });

  it("view-only from the share makes the writer read-only, and back", async () => {
    const browser = await createFakeBrowserLibrary();
    libraries.push(browser.library);
    const tab = openTab(browser);
    const handle = tab.open();
    await until(() => handle.getState().ready, "ready");
    tab.session.setReadOnly?.("doc", "view_only");
    expect(handle.getState().readOnlyReason).toBe("view_only");
    tab.session.setReadOnly?.("doc", null);
    expect(handle.getState().readOnlyReason).toBeNull();
  });

  it("a mirror keeps its own reason; view-only never clears it", async () => {
    const browser = await createFakeBrowserLibrary();
    libraries.push(browser.library);
    const writer = openTab(browser).open();
    await until(() => writer.getState().ready, "writer ready");
    const tab = openTab(browser);
    const mirror = tab.open();
    await until(() => mirror.getState().ready, "mirror ready");
    const reason = mirror.getState().readOnlyReason;
    expect(reason).not.toBeNull();
    tab.session.setReadOnly?.("doc", "view_only");
    tab.session.setReadOnly?.("doc", null);
    expect(mirror.getState().readOnlyReason).toBe(reason);
  });
});
