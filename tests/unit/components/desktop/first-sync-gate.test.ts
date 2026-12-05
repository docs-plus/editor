/**
 * `FirstSyncGate` (P4.5): a join's editor waits for its first sync or the
 * server's content. Mounted on the empty document, the editor's Yjs
 * binding would write its own empty title beside the shared one
 * (share-join.spec.ts on windows-latest). Every other document passes.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";

import {
  awaitsFirstContent,
  FirstSyncGate,
} from "@/components/desktop/share/first-sync-gate";
import type {
  DocHandle,
  DocHandleState,
  DocSession,
} from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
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
  const counts = { opened: 0, released: 0 };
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

function render(session: DocSession) {
  host = document.createElement("div");
  root = createRoot(host);
  act(() =>
    root?.render(
      createElement(
        DocSessionProvider,
        { value: session },
        createElement(
          FirstSyncGate,
          { docId: DOC },
          createElement("p", { "data-testid": "editor" }),
        ),
      ),
    ),
  );
  return {
    editorShown: () => host?.querySelector('[data-testid="editor"]') !== null,
    skeletonShown: () => host?.querySelector('[aria-busy="true"]') !== null,
  };
}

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
    expect(fake.counts).toEqual({ opened: 1, released: 0 });
    act(() => root?.unmount());
    root = null;
    expect(fake.counts).toEqual({ opened: 1, released: 1 });
  });
});
