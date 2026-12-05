/**
 * Copy to a new document (#431): a document refused for its size is copied
 * into a new document without its history, under a new id, and listed as
 * a tab only once the server holds the copy.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { MAX_TABS_PER_CLIENT } from "@/lib/constants";
import {
  DOCUMENT_FRAGMENT,
  jsonToYDoc,
  proseMirrorFromJSON,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import type { DocumentEntry } from "@/lib/platform/document-index";
import {
  type CopyOutcome,
  type CopyProgress,
  type CopySessions,
  copyToNewTab as copy,
  resetCopiesForTests,
  TAB_COPY_ORIGIN,
} from "@/lib/tab-copy";
import type { TabList } from "@/lib/tab-restore";
import { MemoryDocumentIndex } from "@/tests/helpers/memory-document-index";

type Listener = (...args: unknown[]) => void;

/** A collab session whose server answers when the test says so. */
function fakeSession() {
  const doc = new Y.Doc();
  const events = new Map<string, Set<Listener>>();
  const sessionListeners = new Set<() => void>();
  const provider = {
    hasUnsyncedChanges: false,
    on(name: string, listener: Listener) {
      if (!events.has(name)) events.set(name, new Set());
      events.get(name)?.add(listener);
    },
    off(name: string, listener: Listener) {
      events.get(name)?.delete(listener);
    },
    emit(name: string, ...args: unknown[]) {
      for (const listener of events.get(name) ?? []) listener(...args);
    },
    listeners: () =>
      [...events.values()].reduce((sum, set) => sum + set.size, 0),
  };
  // Like the real provider: a local update is unsynced until acknowledged.
  doc.on("update", () => {
    provider.hasUnsyncedChanges = true;
  });
  const session = {
    doc,
    provider,
    rejectedReason: null as string | null,
    hasLocalCopy: false,
    hasSynced: false,
    listeners: sessionListeners,
  };
  return {
    session,
    sync() {
      session.hasSynced = true;
      provider.emit("synced");
    },
    acknowledge() {
      provider.hasUnsyncedChanges = false;
      provider.emit("unsyncedChanges", { number: 0 });
    },
    refuse(reason: string) {
      session.rejectedReason = reason;
      for (const listener of sessionListeners) listener();
    },
  };
}

/** Sessions by document name, each made on its first acquire. */
const fakes = new Map<string, ReturnType<typeof fakeSession>>();
const acquired: string[] = [];
const released: string[] = [];
const forgotten: string[] = [];

/** collab-session's calls, over fake sessions. */
const sessions = {
  acquire: (name: string) => {
    acquired.push(name);
    let fake = fakes.get(name);
    if (!fake) {
      fake = fakeSession();
      fakes.set(name, fake);
    }
    return fake.session;
  },
  release: (name: string) => {
    released.push(name);
  },
  subscribe: (
    session: { listeners: Set<() => void> },
    listener: () => void,
  ) => {
    session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  },
  forget: (name: string) => {
    forgotten.push(name);
  },
} as unknown as CopySessions;

/** The shared socket, connected until the test says otherwise. */
const socket = {
  connected: true,
  listeners: new Set<() => void>(),
  online: () => socket.connected,
  subscribe(listener: () => void) {
    socket.listeners.add(listener);
    return () => socket.listeners.delete(listener);
  },
  set(connected: boolean) {
    socket.connected = connected;
    for (const listener of socket.listeners) listener();
  },
};

/** The one copy session the test made. */
function copySession() {
  const [name] = acquired;
  const fake = name ? fakes.get(name) : undefined;
  if (!fake) throw new Error("no copy session");
  return { name, ...fake };
}

const SOURCE_ID = "tab-1";

const copyToNewTab = (
  list: TabList,
  source: { title?: string; doc: Y.Doc },
  {
    deadlineMs,
    onProgress,
  }: { deadlineMs?: number; onProgress?: (p: CopyProgress) => void } = {},
) =>
  copy(
    list,
    { id: SOURCE_ID, ...source },
    { sessions, connection: socket, deadlineMs, onProgress },
  );

/** A tab list of `count` tabs, the source (`tab-1`) open, over a real index. */
function tabList(count = 3, { active = SOURCE_ID } = {}) {
  const index = new MemoryDocumentIndex({
    items: Array.from(
      { length: count },
      (_, i): DocumentEntry => ({
        id: `tab-${i}`,
        title: `Tab ${i}`,
        createdAt: i,
      }),
    ),
  });
  const activated: string[] = [];
  const list: TabList = {
    index: () => index,
    activate: (id) => activated.push(id),
    active: () => active,
  };
  const ids = () => index.snapshot().items.map((item) => item.id);
  return { list, index, ids, activated };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `promise` has settled, without waiting for it. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol("pending");
  return (
    (await Promise.race([promise, settle().then(() => pending)])) !== pending
  );
}

const CONTENT: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Notes" }],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "kept " },
        { type: "text", text: "bold", marks: [{ type: "bold" }] },
      ],
    },
  ],
};

/** `CONTENT` after `cycles` pastes of `lines` paragraphs, each cleared. */
function sourceWithHistory(cycles: number, lines: number): Y.Doc {
  const doc = jsonToYDoc(CONTENT);
  const write = (json: JSONContent) =>
    doc.transact(() =>
      updateYFragment(
        doc,
        doc.getXmlFragment(DOCUMENT_FRAGMENT),
        proseMirrorFromJSON(json),
        { mapping: new Map(), isOMark: new Map() },
      ),
    );
  const pasted: JSONContent = {
    ...CONTENT,
    content: [
      ...(CONTENT.content ?? []),
      ...Array.from({ length: lines }, () => ({
        type: "paragraph",
        content: [{ type: "text", text: "a" }],
      })),
    ],
  };
  for (let cycle = 0; cycle < cycles; cycle++) {
    write(pasted);
    write(CONTENT);
  }
  return doc;
}

const blocks = (doc: Y.Doc) => doc.getXmlFragment(DOCUMENT_FRAGMENT).length;

afterEach(() => {
  resetCopiesForTests();
  fakes.clear();
  acquired.length = 0;
  released.length = 0;
  forgotten.length = 0;
  socket.connected = true;
  socket.listeners.clear();
});

describe("copyToNewTab", () => {
  it("writes the copy under a new id, then lists and opens it once acknowledged", async () => {
    const source = sourceWithHistory(5, 500);
    const sourceBytes = Y.encodeStateAsUpdate(source).byteLength;
    const { list, ids, index, activated } = tabList();
    const before = ids();

    const copying = copyToNewTab(list, { title: "Notes", doc: source });
    await settle();
    const fake = copySession();
    let copiedOrigin: unknown;
    fake.session.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      copiedOrigin = origin;
    });
    // Nothing is listed or written before the new document's first sync.
    expect(ids()).toEqual(before);
    expect(before).not.toContain(fake.name);
    expect(blocks(fake.session.doc)).toBe(0);

    fake.sync();
    await settle();
    expect(yDocToJSON(fake.session.doc)).toEqual(yDocToJSON(source));
    expect(copiedOrigin).toBe(TAB_COPY_ORIGIN);
    // Written under the new document's own client id, with no deletions.
    const { structs, ds } = Y.decodeUpdate(
      Y.encodeStateAsUpdate(fake.session.doc),
    );
    expect(
      structs.every((s) => s.id.client === fake.session.doc.clientID),
    ).toBe(true);
    expect(ds.clients.size).toBe(0);
    const copyBytes = Y.encodeStateAsUpdate(fake.session.doc).byteLength;
    expect(copyBytes).toBeLessThan(sourceBytes / 50);
    // Still unlisted until the server holds it.
    expect(ids()).toEqual(before);

    fake.acknowledge();
    expect(await copying).toBe("copied");
    // Listed under the id it was written to, right after its source.
    expect(ids()).toEqual(["tab-0", "tab-1", fake.name, "tab-2"]);
    expect(index.snapshot().items[2].title).toBe("Notes");
    expect(activated).toEqual([fake.name]);
    expect(released).toEqual([fake.name]);
    expect(forgotten).toEqual([]);
    expect(fake.session.provider.listeners()).toBe(0);
    expect(socket.listeners.size).toBe(0);
  });

  it("lists a copy of an untitled document as Untitled", async () => {
    const { list, index } = tabList();
    const copying = copyToNewTab(list, { doc: jsonToYDoc(CONTENT) });
    await settle();
    copySession().sync();
    await settle();
    copySession().acknowledge();
    expect(await copying).toBe("copied");
    expect(index.snapshot().items[2].title).toBe("Untitled");
  });

  it("only lists the copy when its source is no longer the open tab", async () => {
    const { list, ids, activated } = tabList(3, { active: "tab-2" });
    const copying = copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    await settle();
    copySession().sync();
    await settle();
    copySession().acknowledge();
    expect(await copying).toBe("copied");
    expect(ids()).toContain(copySession().name);
    expect(activated).toEqual([]);
  });

  it("keeps waiting, saying so, when the upload outlasts the deadline", async () => {
    const { list, ids } = tabList();
    const progress: CopyProgress[] = [];
    const copying = copyToNewTab(
      list,
      { title: "Notes", doc: jsonToYDoc(CONTENT) },
      { deadlineMs: 20, onProgress: (p) => progress.push(p) },
    );
    await settle();
    const fake = copySession();
    fake.sync();
    await wait(40);
    // Connected and unacknowledged: not a failure, however long it takes.
    expect(await settled(copying)).toBe(false);
    expect(progress).toEqual(["copying", "saving"]);
    expect(ids()).not.toContain(fake.name);

    fake.acknowledge();
    expect(await copying).toBe("copied");
    expect(ids()).toContain(fake.name);
  });

  it("follows the copy in progress instead of starting another", async () => {
    const { list, ids } = tabList();
    const source = { title: "Notes", doc: jsonToYDoc(CONTENT) };
    const first = copyToNewTab(list, source, { deadlineMs: 5 });
    await settle();
    copySession().sync();
    await wait(15);
    const progress: CopyProgress[] = [];
    // A retry, or the notice mounted again, while it is still saving.
    const second = copyToNewTab(list, source, {
      onProgress: (p) => progress.push(p),
    });
    expect(progress).toEqual(["saving"]);
    expect(acquired).toHaveLength(1);

    copySession().acknowledge();
    expect(await first).toBe("copied");
    expect(await second).toBe("copied");
    expect(ids().filter((id) => id === copySession().name)).toHaveLength(1);
    expect(ids()).toHaveLength(4);
  });

  it("resumes the same copy after the connection was lost, without writing it twice", async () => {
    const { list, ids } = tabList();
    const source = { title: "Notes", doc: jsonToYDoc(CONTENT) };
    const first = copyToNewTab(list, source);
    await settle();
    const fake = copySession();
    fake.sync();
    await settle();
    socket.set(false);
    expect(await first).toBe("offline");
    // Written, so not forgotten: it uploads when the socket is back.
    expect(forgotten).toEqual([]);
    expect(ids()).not.toContain(fake.name);
    const written = blocks(fake.session.doc);
    expect(written).toBe(2);

    socket.set(true);
    const retry = copyToNewTab(list, source);
    await settle();
    expect(new Set(acquired)).toEqual(new Set([fake.name]));
    expect(blocks(fake.session.doc)).toBe(written);
    fake.acknowledge();
    expect(await retry).toBe("copied");
    expect(ids().filter((id) => id === fake.name)).toHaveLength(1);
  });

  it("ends as offline, keeping the copy, when a rejoin is turned away after the write", async () => {
    const { list, ids } = tabList();
    const source = { title: "Notes", doc: jsonToYDoc(CONTENT) };
    const first = copyToNewTab(list, source);
    await settle();
    const fake = copySession();
    fake.sync();
    await settle();
    // A rate or connection limit refuses the rejoin: nothing is rejected,
    // the socket stays up, and the server won't acknowledge this session.
    fake.session.provider.emit("authenticationFailed", {
      reason: "rate_limited",
    });
    expect(await first).toBe("offline");
    expect(forgotten).toEqual([]);
    expect(ids()).not.toContain(fake.name);
    expect(fake.session.provider.listeners()).toBe(0);

    const retry = copyToNewTab(list, source);
    await settle();
    expect(new Set(acquired)).toEqual(new Set([fake.name]));
    expect(blocks(fake.session.doc)).toBe(2);
    fake.acknowledge();
    expect(await retry).toBe("copied");
  });

  it("fails offline at once, without a session or a tab", async () => {
    socket.connected = false;
    const { list, ids } = tabList();
    const before = ids();
    expect(
      await copyToNewTab(list, { title: "Notes", doc: jsonToYDoc(CONTENT) }),
    ).toBe("offline");
    expect(acquired).toEqual([]);
    expect(ids()).toEqual(before);
  });

  it("refuses at the tab limit without a session or a tab", async () => {
    const { list, ids } = tabList(MAX_TABS_PER_CLIENT);
    const outcome = await copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    expect(outcome).toBe("tab_limit");
    expect(ids()).toHaveLength(MAX_TABS_PER_CLIENT);
    expect(acquired).toEqual([]);
  });

  it("lists nothing and forgets the copy when the server refuses it", async () => {
    const { list, ids, activated } = tabList();
    const before = ids();
    const copying = copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    await settle();
    const fake = copySession();
    fake.sync();
    fake.refuse("document_too_large");
    expect(await copying).toBe("failed");
    expect(ids()).toEqual(before);
    expect(activated).toEqual([]);
    expect(released).toEqual([fake.name]);
    expect(forgotten).toEqual([fake.name]);

    // The next try is a new copy, not the refused one.
    const retry = copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    await settle();
    expect(acquired).toHaveLength(2);
    expect(acquired[1]).not.toBe(fake.name);
    fakes.get(acquired[1])?.refuse("document_too_large");
    expect(await retry).toBe("failed");
  });

  it("fails, listing nothing, when the new document never syncs", async () => {
    const { list, ids, activated } = tabList();
    const before = ids();
    const outcome = await copyToNewTab(
      list,
      { title: "Notes", doc: jsonToYDoc(CONTENT) },
      { deadlineMs: 5 },
    );
    expect(outcome).toBe("failed");
    expect(ids()).toEqual(before);
    expect(activated).toEqual([]);
    const fake = copySession();
    expect(blocks(fake.session.doc)).toBe(0);
    expect(released).toEqual([fake.name]);
    expect(forgotten).toEqual([fake.name]);
  });

  it("keeps a saved copy for the next try when the list filled up meanwhile", async () => {
    const { list, index, ids } = tabList(MAX_TABS_PER_CLIENT - 1);
    const source = { title: "Notes", doc: jsonToYDoc(CONTENT) };
    const first = copyToNewTab(list, source);
    await settle();
    const fake = copySession();
    fake.sync();
    await settle();
    index.create({ title: "Someone else's" });
    fake.acknowledge();
    expect(await first).toBe("tab_limit" satisfies CopyOutcome);
    expect(ids()).not.toContain(fake.name);

    await index.trash(["tab-2"]);
    const retry = copyToNewTab(list, source);
    await settle();
    expect(new Set(acquired)).toEqual(new Set([fake.name]));
    expect(await retry).toBe("copied");
    expect(ids()).toContain(fake.name);
    expect(blocks(fake.session.doc)).toBe(2);
  });
});
