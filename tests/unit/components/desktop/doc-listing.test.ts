/**
 * `docListing` (#446): a document joined or made a moment ago is stored
 * before the library lists it. The window must wait for it, never call it
 * trashed; a document or template really in the Trash still says so, and
 * stays trashed while the library lists it nowhere (a guard for a Trash
 * emptied with it open, `RpcLibraryIndex.purgeTrash`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  type DocListing,
  docListing,
  settleListing,
  type TrashAtOpen,
  trashedEntry,
  useDocListing,
  withTrashAtOpen,
} from "@/components/desktop/doc-listing";
import type { DocStore } from "@/lib/platform/doc-store";
import type { DocumentEntry, TrashedItem } from "@/lib/platform/document-index";
import { createLocalSession } from "@/lib/platform/local-session";
import { MemoryDocStore } from "@/lib/platform/memory-doc-store";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const entry = (id: string): DocumentEntry => ({
  id,
  title: `Title ${id}`,
  createdAt: 1,
});
const trashRow = (id: string): TrashedItem => ({
  kind: "doc",
  id,
  title: `Title ${id}`,
  trashedAt: 1,
  folderId: null,
});

type Snapshot = Parameters<typeof docListing>[0];

/** `store`, with `ids` in the Trash as storage reports them. */
const trashedIn = (store: DocStore, ids: string[]): DocStore => ({
  append: (docId, record) => store.append(docId, record),
  compact: (docId, state, upToSeq) => store.compact(docId, state, upToSeq),
  close: (docId) => store.close(docId),
  flush: () => store.flush(),
  load: async (docId) => ({
    ...(await store.load(docId)),
    trashed: ids.includes(docId),
  }),
});

const snapshot = ({
  items = [],
  trashed = [],
  trash = trashed,
  ready = true,
  listsTrashed = true,
}: {
  items?: string[];
  /** Trashed documents (`trashed`). */
  trashed?: string[];
  /** Trash rows; by default one per trashed document. */
  trash?: string[];
  ready?: boolean;
  /** False: an index that leaves `trashed` out. */
  listsTrashed?: boolean;
}): Snapshot => ({
  ready,
  items: items.map(entry),
  trashed: listsTrashed ? trashed.map(entry) : undefined,
  trash: trash.map(trashRow),
});

describe("docListing", () => {
  test("a document the library lists is listed", () => {
    expect(docListing(snapshot({ items: ["a"] }), "a", false)).toBe("listed");
  });

  test("a document in the Trash is trashed", () => {
    expect(docListing(snapshot({ trashed: ["a"] }), "a", false)).toBe(
      "trashed",
    );
  });

  test("a trashed template (a Trash row only, not in `trashed`) is trashed", () => {
    const trashedTemplate = snapshot({ trashed: [], trash: ["t"] });
    expect(docListing(trashedTemplate, "t", false)).toBe("trashed");
    expect(trashedEntry(trashedTemplate, "t")?.title).toBe("Title t");
  });

  test("a document listed nowhere yet waits, never trashed (#446)", () => {
    expect(
      docListing(snapshot({ items: ["b"], trashed: ["c"] }), "a", false),
    ).toBe("unlisted");
  });

  test("the Playground and live templates are listed though the lists skip them", () => {
    expect(docListing(snapshot({}), "a", true)).toBe("listed");
  });

  test("before the library loads, nothing is held or trashed", () => {
    expect(
      docListing(snapshot({ trashed: ["a"], ready: false }), "a", false),
    ).toBe("listed");
  });

  test("before the library loads, storage's answer at open decides (#480)", () => {
    const loading = snapshot({ ready: false });
    expect(docListing(loading, "a", false, true)).toBe("trashed");
    expect(docListing(loading, "a", false, false)).toBe("listed");
    // Once loaded, the lists decide: restored since, it is listed.
    expect(docListing(snapshot({ items: ["a"] }), "a", false, true)).toBe(
      "listed",
    );
  });

  test("an index that doesn't list the Trash's documents calls a missing one trashed", () => {
    expect(docListing(snapshot({ listsTrashed: false }), "a", false)).toBe(
      "trashed",
    );
  });
});

describe("settleListing", () => {
  test("trashed stays trashed while the library lists it nowhere", () => {
    expect(settleListing("trashed", "unlisted")).toBe("trashed");
  });

  test("anything else takes the library's answer", () => {
    expect(settleListing("trashed", "listed")).toBe("listed");
    expect(settleListing("listed", "trashed")).toBe("trashed");
    expect(settleListing("listed", "unlisted")).toBe("unlisted");
    expect(settleListing("unlisted", "listed")).toBe("listed");
  });
});

/** Records each listing the hook returns. */
function Probe(props: {
  snap: Snapshot;
  id: string | null;
  elsewhere: boolean;
  seen: DocListing[];
  trashAtOpen?: TrashAtOpen;
}) {
  props.seen.push(
    useDocListing(props.snap, props.id, props.elsewhere, props.trashAtOpen),
  );
  return null;
}

describe("useDocListing", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  function mount() {
    const seen: DocListing[] = [];
    root = createRoot(document.createElement("div"));
    const show = (snap: Snapshot, id: string | null, elsewhere = false) =>
      act(() =>
        root?.render(createElement(Probe, { snap, id, elsewhere, seen })),
      );
    return { show, now: () => seen.at(-1) };
  }

  test("an open template moved to Trash turns trashed (review: scenario A)", () => {
    const view = mount();
    view.show(snapshot({}), "t", true);
    expect(view.now()).toBe("listed");
    view.show(snapshot({ trash: ["t"] }), "t", false);
    expect(view.now()).toBe("trashed");
  });

  test("a trashed template reopened after a restart is trashed, never waits (scenario B)", () => {
    const view = mount();
    view.show(snapshot({ trash: ["t"] }), "t", false);
    expect(view.now()).toBe("trashed");
  });

  test("a Trash emptied with the trashed document open keeps it trashed (a guard: purgeTrash)", () => {
    const view = mount();
    view.show(snapshot({ trashed: ["a"] }), "a");
    expect(view.now()).toBe("trashed");
    // purgeTrash drops every Trash row before storage refuses the open one.
    view.show(snapshot({ trashed: [] }), "a");
    expect(view.now()).toBe("trashed");
    view.show(snapshot({ trashed: ["a"] }), "a");
    expect(view.now()).toBe("trashed");
    // Restored: listed again.
    view.show(snapshot({ items: ["a"] }), "a");
    expect(view.now()).toBe("listed");
  });

  test("a document trashed at open is trashed before the lists load (#480)", async () => {
    const memory = new MemoryDocStore();
    const { store, trashAtOpen } = withTrashAtOpen(trashedIn(memory, ["a"]));
    const seen: DocListing[] = [];
    root = createRoot(document.createElement("div"));
    const loading = snapshot({ ready: false });
    const show = (id: string) =>
      act(() =>
        root?.render(
          createElement(Probe, {
            snap: loading,
            id,
            elsewhere: false,
            seen,
            trashAtOpen,
          }),
        ),
      );
    show("a");
    expect(seen.at(-1)).toBe("listed");
    await act(async () => {
      await store.load("a");
    });
    expect(seen.at(-1)).toBe("trashed");
    show("b");
    await act(async () => {
      await store.load("b");
    });
    expect(seen.at(-1)).toBe("listed");
  });

  test("the answer is in before the session is ready, so the editor never mounts editable", async () => {
    const { store, trashAtOpen } = withTrashAtOpen(
      trashedIn(new MemoryDocStore(), ["a"]),
    );
    const session = createLocalSession({ store, scheduleIdle: () => {} });
    const handle = session.open("a");
    const atReady: boolean[] = [];
    await new Promise<void>((resolve) => {
      const off = handle.subscribe(() => {
        if (!handle.getState().ready) return;
        atReady.push(trashAtOpen.has("a"));
        off();
        resolve();
      });
    });
    expect(atReady).toEqual([true]);
    handle.release();
  });

  test("another document starts afresh", () => {
    const view = mount();
    view.show(snapshot({ trashed: ["a"] }), "a");
    view.show(snapshot({ trashed: ["a"] }), "b");
    expect(view.now()).toBe("unlisted");
  });
});
