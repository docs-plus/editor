/**
 * `useLiveShare` confirms a document on every sync (P4.5). A join's row
 * reads Live, not Joining, once anything is stored, so the hook's read can
 * come after the schema stamp; leaving Joining is then never seen, and the
 * sync alone must make the document authoritative (share-join.spec.ts on
 * windows-latest).
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";

import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocSession } from "@/lib/platform/doc-session";
import type { SyncAttachOptions } from "@/lib/platform/sync-attachment";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

// The socket, faked only while `fake.on`: other files use the real one.
const real = await import("@/lib/platform/desktop/hocus-sync-attachment");
const realAttach = real.hocusSyncAttachment.attach.bind(
  real.hocusSyncAttachment,
);
const fake = { on: false };
mock.module("@/lib/platform/desktop/hocus-sync-attachment", () => ({
  ...real,
  hocusSyncAttachment: {
    attach(options: SyncAttachOptions) {
      if (!fake.on) return realAttach(options);
      // The server's first sync, a moment after the socket opens.
      const timer = setTimeout(
        () => options.onSignal({ type: "SYNCED", role: "edit" }),
        5,
      );
      return () => clearTimeout(timer);
    },
  },
}));
const { useLiveShare } = await import(
  "@/components/desktop/share/use-live-share"
);

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});
afterAll(() => {
  fake.on = false;
});

function Probe({
  bridge,
  session,
}: {
  bridge: TinydocyBridge;
  session: DocSession;
}) {
  useLiveShare(bridge, session, DOC);
  return null;
}

async function settle() {
  for (let i = 0; i < 20; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

function harness(status: "joining" | "live") {
  const answers: Record<string, unknown> = {
    "share.info": { shares: true },
    "share.state": {
      shareId: "s",
      role: "edit",
      owner: false,
      status,
      statusReason: null,
    },
    "share.connection": {
      server: "ws://127.0.0.1:1",
      documentName: "share:s",
      role: "edit",
      token: "t",
    },
  };
  const bridge = {
    invoke: async (channel: string) =>
      channel in answers
        ? { ok: true, value: answers[channel] }
        : { ok: false, error: { code: "x", retryable: false } },
    on: () => () => {},
  } as unknown as TinydocyBridge;
  const synced: string[] = [];
  const session = {
    open: () => ({
      docId: DOC,
      doc: new Y.Doc(),
      awareness: {},
      provider: null,
      getState: () => ({
        ready: true,
        authoritative: false,
        readOnlyReason: null,
        error: null,
      }),
      subscribe: () => () => {},
      flush: async () => {},
      release: () => {},
    }),
    flush: async () => {},
    setReadOnly: () => {},
    markSynced: (docId: string) => synced.push(docId),
  } as unknown as DocSession;
  root = createRoot(document.createElement("div"));
  act(() => root?.render(createElement(Probe, { bridge, session })));
  return synced;
}

describe("useLiveShare: the first sync confirms the document", () => {
  for (const status of ["joining", "live"] as const) {
    test(`a join read as ${status === "joining" ? "Joining" : "Live (stamp stored first)"}`, async () => {
      fake.on = true;
      try {
        const synced = harness(status);
        await settle();
        expect(synced).toContain(DOC);
      } finally {
        fake.on = false;
      }
    });
  }
});
