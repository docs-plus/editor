/**
 * Copy to a new document (#431): a document refused for its size is copied
 * into a new tab without its history, and the tab opens only once the
 * server holds the copy.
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
  type CopySessions,
  copyToNewTab as copy,
  TAB_COPY_ORIGIN,
} from "@/lib/tab-copy";
import type { TabList } from "@/lib/tab-restore";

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

let current = fakeSession();
const acquired: string[] = [];
const released: string[] = [];

/** collab-session's calls, over the fake session. */
const sessions = {
  acquire: (name: string) => {
    acquired.push(name);
    return current.session;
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
} as unknown as CopySessions;

const copyToNewTab = (
  list: TabList,
  source: { title: string; doc: Y.Doc },
  timeoutMs?: number,
) => copy(list, source, { sessions, timeoutMs });

/** A tab list holding `count` tabs, recording what the copy does to it. */
function tabList(count = 2, { creates = true } = {}) {
  const items: DocumentEntry[] = Array.from({ length: count }, (_, i) => ({
    id: `tab-${i}`,
    title: `Tab ${i}`,
    createdAt: i,
  }));
  const activated: string[] = [];
  const list: TabList = {
    index: () =>
      ({
        snapshot: () => ({ ready: true, items }),
        create: (init?: { title?: string }) => {
          if (!creates) return null;
          const tab = { id: "copy-1", title: init?.title ?? "", createdAt: 9 };
          items.push(tab);
          return tab;
        },
      }) as unknown as ReturnType<TabList["index"]>,
    activate: (id) => activated.push(id),
  };
  return { list, items, activated };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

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

afterEach(() => {
  current = fakeSession();
  acquired.length = 0;
  released.length = 0;
});

describe("copyToNewTab", () => {
  it("copies the content without its history, then opens the tab once acknowledged", async () => {
    const source = sourceWithHistory(5, 500);
    const sourceBytes = Y.encodeStateAsUpdate(source).byteLength;
    const { list, items, activated } = tabList();
    const fake = current;
    let copiedOrigin: unknown;
    fake.session.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      copiedOrigin = origin;
    });

    const copying = copyToNewTab(list, { title: "Notes", doc: source });
    await settle();
    expect(items.at(-1)?.title).toBe("Notes");
    expect(acquired).toEqual(["copy-1"]);
    // Nothing is written before the new document's first sync.
    expect(fake.session.doc.getXmlFragment(DOCUMENT_FRAGMENT).length).toBe(0);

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

    expect(activated).toEqual([]);
    fake.acknowledge();
    expect(await copying).toBe("copied");
    expect(activated).toEqual(["copy-1"]);
    expect(released).toEqual(["copy-1"]);
    expect(fake.session.provider.listeners()).toBe(0);
  });

  it("refuses at the tab limit without listing a tab", async () => {
    const { list, items } = tabList(MAX_TABS_PER_CLIENT);
    const outcome = await copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    expect(outcome).toBe("tab_limit");
    expect(items).toHaveLength(MAX_TABS_PER_CLIENT);
    expect(acquired).toEqual([]);
  });

  it("fails when the list can't take a tab", async () => {
    const { list } = tabList(2, { creates: false });
    expect(
      await copyToNewTab(list, { title: "", doc: jsonToYDoc(CONTENT) }),
    ).toBe("failed");
    expect(acquired).toEqual([]);
  });

  it("fails without opening the tab when the server refuses the copy", async () => {
    const { list, activated } = tabList();
    const fake = current;
    const copying = copyToNewTab(list, {
      title: "Notes",
      doc: jsonToYDoc(CONTENT),
    });
    await settle();
    fake.sync();
    fake.refuse("document_too_large");
    expect(await copying).toBe("failed");
    expect(activated).toEqual([]);
    expect(released).toEqual(["copy-1"]);
  });

  it("fails when the new document never syncs", async () => {
    const { list, activated } = tabList();
    const outcome = await copyToNewTab(
      list,
      { title: "Notes", doc: jsonToYDoc(CONTENT) },
      5,
    );
    expect(outcome).toBe("failed");
    expect(activated).toEqual([]);
    expect(current.session.doc.getXmlFragment(DOCUMENT_FRAGMENT).length).toBe(
      0,
    );
    expect(released).toEqual(["copy-1"]);
  });
});
