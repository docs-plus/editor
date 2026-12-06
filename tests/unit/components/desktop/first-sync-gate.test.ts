/**
 * `FirstSyncGate` (P4.5): a join's editor waits for its first sync or the
 * server's content. Mounted on the empty document, the editor's Yjs
 * binding would write its own empty title beside the shared one
 * (share-join.spec.ts on windows-latest). Every other document passes.
 * While it waits, a banner says why in the chip's words, with Cancel
 * (#440 review); once lifted it stays open and observes nothing.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";

import {
  awaitsFirstContent,
  FirstSyncGate,
  type JoinWait,
  joinWaitText,
} from "@/components/desktop/share/first-sync-gate";
import type {
  DocHandle,
  DocHandleState,
  DocSession,
} from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import { LOCAL } from "@/lib/sync/doc-sync-state";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const JOINING: DocHandleState = {
  ready: true,
  authoritative: false,
  readOnlyReason: null,
  error: null,
};

/** One document's handle, with its state set from the test. */
function fakeSession(initial: DocHandleState) {
  const doc = new Y.Doc();
  let state = initial;
  const listeners = new Set<() => void>();
  const counts = { opened: 0, released: 0, listeners: () => listeners.size };
  const handle: DocHandle = {
    docId: DOC,
    doc,
    awareness: {} as DocHandle["awareness"],
    provider: null,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush: async () => {},
    release: () => {
      counts.released++;
    },
  };
  const session = {
    open: () => {
      counts.opened++;
      return handle;
    },
    flush: async () => {},
  } as DocSession;
  return {
    session,
    handle,
    doc,
    counts,
    setState(next: Partial<DocHandleState>) {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  };
}

/** The server's title, as a remote update would bring it. */
function addTitle(doc: Y.Doc) {
  const heading = new Y.XmlElement("heading");
  heading.insert(0, [new Y.XmlText("Q4 plan")]);
  doc.getXmlFragment(EDITOR_FRAGMENT_NAME).insert(0, [heading]);
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host = null;
});

function render(
  session: DocSession,
  join?: JoinWait,
  unlisted = false,
  unlistedWaitMs?: number,
) {
  host = document.createElement("div");
  root = createRoot(host);
  const tree = (value?: JoinWait, hold = unlisted) =>
    createElement(
      DocSessionProvider,
      { value: session },
      createElement(
        FirstSyncGate,
        { docId: DOC, join: value, unlisted: hold, unlistedWaitMs },
        createElement("p", { "data-testid": "editor" }),
      ),
    );
  act(() => root?.render(tree(join)));
  return {
    editorShown: () => host?.querySelector('[data-testid="editor"]') !== null,
    skeletonShown: () => host?.querySelector('[aria-busy="true"]') !== null,
    bannerText: () =>
      host?.querySelector('[data-testid="first-sync-banner"] [role="status"]')
        ?.textContent ?? null,
    cancelButton: () =>
      [...(host?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent === "Cancel joining",
      ) ?? null,
    rerender: (value?: JoinWait, hold = unlisted) =>
      act(() => root?.render(tree(value, hold))),
  };
}

const joining = (
  state: JoinWait["state"],
  cancel: () => void = () => {},
): JoinWait => ({ state, resolved: true, cancel });

describe("awaitsFirstContent", () => {
  test("only a loaded, unconfirmed and empty document waits", () => {
    const fake = fakeSession(JOINING);
    expect(awaitsFirstContent(fake.handle)).toBe(true);
    fake.setState({ authoritative: true });
    expect(awaitsFirstContent(fake.handle)).toBe(false);
    fake.setState({ authoritative: false, ready: false });
    expect(awaitsFirstContent(fake.handle)).toBe(false);
    fake.setState({ ready: true });
    addTitle(fake.doc);
    expect(awaitsFirstContent(fake.handle)).toBe(false);
  });
});

describe("FirstSyncGate", () => {
  test("a join shows the skeleton, never the editor, until its first sync", () => {
    const fake = fakeSession(JOINING);
    const view = render(fake.session);
    expect(view.editorShown()).toBe(false);
    expect(view.skeletonShown()).toBe(true);
    act(() => fake.setState({ authoritative: true }));
    expect(view.editorShown()).toBe(true);
  });

  test("the server's content lets the editor in, even before the sync is marked", () => {
    const fake = fakeSession(JOINING);
    const view = render(fake.session);
    expect(view.editorShown()).toBe(false);
    act(() => addTitle(fake.doc));
    expect(view.editorShown()).toBe(true);
  });

  test("a Local document shows the editor at once", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    const view = render(fake.session);
    expect(view.editorShown()).toBe(true);
  });

  test("one handle per document, given back on unmount", () => {
    const fake = fakeSession(JOINING);
    render(fake.session);
    expect(fake.counts).toMatchObject({ opened: 1, released: 0 });
    act(() => root?.unmount());
    root = null;
    expect(fake.counts).toMatchObject({ opened: 1, released: 1 });
  });

  test("the editor shows while the document loads; a join's skeleton then replaces it", () => {
    const fake = fakeSession({ ...JOINING, ready: false });
    const view = render(fake.session);
    // Not loaded: not known to be a join, so nothing holds the editor.
    expect(view.editorShown()).toBe(true);
    act(() => fake.setState({ ready: true }));
    expect(view.editorShown()).toBe(false);
    expect(view.skeletonShown()).toBe(true);
    act(() => addTitle(fake.doc));
    expect(view.editorShown()).toBe(true);
  });

  test("once lifted it stays open and stops observing (#440 review)", () => {
    const fake = fakeSession(JOINING);
    const view = render(fake.session);
    expect(fake.counts.listeners()).toBe(1);
    act(() => addTitle(fake.doc));
    expect(view.editorShown()).toBe(true);
    expect(fake.counts.listeners()).toBe(0);
    // A later empty, unconfirmed moment (the text deleted) never brings
    // the skeleton back over the editor.
    act(() => {
      const fragment = fake.doc.getXmlFragment(EDITOR_FRAGMENT_NAME);
      fragment.delete(0, fragment.length);
      fake.setState({ authoritative: false });
    });
    expect(view.editorShown()).toBe(true);
  });

  test("a document that loads as Local stops observing at once", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    render(fake.session);
    expect(fake.counts.listeners()).toBe(0);
  });
});

describe("a document the library doesn't list yet (#446)", () => {
  test("a Local document made a moment ago shows the skeleton until listed", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    const view = render(fake.session, undefined, true);
    expect(view.editorShown()).toBe(false);
    expect(view.skeletonShown()).toBe(true);
    expect(view.bannerText()).toBeNull();
    view.rerender(undefined, false);
    expect(view.editorShown()).toBe(true);
  });

  test("a join synced before it is listed keeps the skeleton until listed", () => {
    const fake = fakeSession(JOINING);
    const view = render(fake.session, undefined, true);
    act(() => fake.setState({ authoritative: true }));
    expect(view.editorShown()).toBe(false);
    view.rerender(undefined, false);
    expect(view.editorShown()).toBe(true);
  });

  test("a library that never lists it lets the editor in after the wait (review)", async () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    const view = render(fake.session, undefined, true, 20);
    expect(view.editorShown()).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(view.editorShown()).toBe(true);
    // Listed nowhere still: it never goes back to waiting.
    view.rerender(undefined, true);
    expect(view.editorShown()).toBe(true);
  });

  test("the wait's timer goes with the gate", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    // The gate's own timer: the only one set for exactly the wait's 20 ms.
    const timers: unknown[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const set = spyOn(globalThis, "setTimeout");
    set.mockImplementation(((handler: () => void, ms?: number) => {
      const id = realSetTimeout(handler, ms);
      if (ms === 20) timers.push(id);
      return id;
    }) as typeof setTimeout);
    const clear = spyOn(globalThis, "clearTimeout");
    try {
      render(fake.session, undefined, true, 20);
      expect(timers).toHaveLength(1);
      act(() => root?.unmount());
      root = null;
      expect(clear).toHaveBeenCalledWith(timers[0]);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });

  test("once listed, it never waits for the library again", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    const view = render(fake.session, undefined, true);
    view.rerender(undefined, false);
    view.rerender(undefined, true);
    expect(view.editorShown()).toBe(true);
  });
});

describe("the waiting banner (#440 review)", () => {
  test("says why in the chip's words, and Cancel gives the join up", () => {
    const fake = fakeSession(JOINING);
    let cancels = 0;
    const view = render(
      fake.session,
      joining({ kind: "joining", connection: "connecting", attempt: 0 }, () => {
        cancels++;
      }),
    );
    expect(view.bannerText()).toBe(
      "Opening the live document. Your copy is saved here as it arrives.",
    );
    act(() => view.cancelButton()?.click());
    expect(cancels).toBe(1);

    view.rerender(
      joining({ kind: "joining", connection: "offline", attempt: 1 }),
    );
    expect(view.bannerText()).toBe(
      "You're offline. The live document opens when you reconnect.",
    );
    view.rerender(
      joining({ kind: "paused", reason: "busy", attempt: 1, joining: true }),
    );
    expect(view.bannerText()).toBe(
      "Sync paused: the server is busy. We'll try again shortly.",
    );
    expect(view.cancelButton()).not.toBeNull();
  });

  test("before the share is read: Joining's words and no Cancel yet", () => {
    const fake = fakeSession(JOINING);
    const view = render(fake.session, {
      state: LOCAL,
      resolved: false,
      cancel: () => {},
    });
    expect(view.bannerText()).toBe(joinWaitText(undefined));
    expect(view.cancelButton()).toBeNull();
  });

  test("no banner for a document that doesn't wait", () => {
    const fake = fakeSession({ ...JOINING, authoritative: true });
    const view = render(fake.session, joining(LOCAL));
    expect(view.bannerText()).toBeNull();
  });
});
