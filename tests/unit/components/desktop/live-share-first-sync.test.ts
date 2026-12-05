/**
 * `useLiveShare` confirms a document on every sync (P4.5). A row that
 * reads Live for a join (one stored before this build's `received`, or a
 * stale read) never shows leaving Joining, so the sync alone must make the
 * document authoritative (share-join.spec.ts on windows-latest).
 *
 * Cancel during a join (#440 review) gives it up through the reducer
 * (`JOIN_CANCELLED`) and `share.stopSyncing`: an empty copy goes to the
 * shell (Trash, the library) without being seeded; one holding text stays
 * as Local; a refusal keeps the join going.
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
const fake: { on: boolean; sync: boolean } = { on: false, sync: true };
mock.module("@/lib/platform/desktop/hocus-sync-attachment", () => ({
  ...real,
  hocusSyncAttachment: {
    attach(options: SyncAttachOptions) {
      if (!fake.on) return realAttach(options);
      // A server that never answers: the join waits.
      if (!fake.sync) return () => {};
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
  fake.sync = true;
});

type Live = ReturnType<typeof useLiveShare>;
/** The hook's latest answer, as the Probe saw it. */
const seen: { current: Live | null } = { current: null };

function Probe({
  bridge,
  session,
  onJoinCancelled,
  out,
}: {
  bridge: TinydocyBridge;
  session: DocSession;
  onJoinCancelled?: (docId: string) => void;
  out: { current: Live | null };
}) {
  out.current = useLiveShare(
    bridge,
    session,
    DOC,
    undefined,
    undefined,
    onJoinCancelled,
  );
  return null;
}

async function settle() {
  for (let i = 0; i < 20; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

function harness(
  status: "joining" | "live",
  options: {
    doc?: Y.Doc;
    stopSyncing?: boolean;
    onJoinCancelled?: (docId: string) => void;
  } = {},
) {
  const calls: string[] = [];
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
  if (options.stopSyncing !== false) answers["share.stopSyncing"] = null;
  const bridge = {
    invoke: async (channel: string) => {
      calls.push(channel);
      return channel in answers
        ? { ok: true, value: answers[channel] }
        : { ok: false, error: { code: "x", retryable: false } };
    },
    on: () => () => {},
  } as unknown as TinydocyBridge;
  const synced: string[] = [];
  const doc = options.doc ?? new Y.Doc();
  const session = {
    open: () => ({
      docId: DOC,
      doc,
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
  act(() =>
    root?.render(
      createElement(Probe, {
        bridge,
        session,
        onJoinCancelled: options.onJoinCancelled,
        out: seen,
      }),
    ),
  );
  return { synced, calls };
}

describe("useLiveShare: the first sync confirms the document", () => {
  for (const status of ["joining", "live"] as const) {
    test(`a join read as ${status === "joining" ? "Joining" : "Live (stamp stored first)"}`, async () => {
      fake.on = true;
      try {
        const { synced } = harness(status);
        await settle();
        expect(synced).toContain(DOC);
      } finally {
        fake.on = false;
      }
    });
  }
});

describe("useLiveShare: Cancel during a join (#440 review)", () => {
  async function waitingJoin(options: Parameters<typeof harness>[1] = {}) {
    fake.on = true;
    fake.sync = false;
    const run = harness("joining", options);
    await settle();
    expect(seen.current?.state.kind).toBe("joining");
    return run;
  }

  test("an empty join: leaves the share, goes to the shell, never seeded", async () => {
    try {
      const left: string[] = [];
      const { synced, calls } = await waitingJoin({
        onJoinCancelled: (id) => left.push(id),
      });
      await act(async () => seen.current?.cancel());
      await settle();
      expect(calls).toContain("share.stopSyncing");
      expect(left).toEqual([DOC]);
      expect(synced).toEqual([]);
      expect(seen.current?.state).toEqual({
        kind: "local",
        shareFailed: false,
      });
    } finally {
      fake.on = false;
      fake.sync = true;
    }
  });

  test("a copy holding text stays here as Local", async () => {
    try {
      const doc = new Y.Doc();
      doc.getXmlFragment("default").insert(0, [new Y.XmlElement("heading")]);
      const left: string[] = [];
      const { synced } = await waitingJoin({
        doc,
        onJoinCancelled: (id) => left.push(id),
      });
      await act(async () => seen.current?.cancel());
      await settle();
      expect(left).toEqual([]);
      expect(synced).toEqual([DOC]);
      expect(seen.current?.notice).toBe(
        "Stopped joining. Your copy is kept here as a Local document.",
      );
    } finally {
      fake.on = false;
      fake.sync = true;
    }
  });

  test("main can't forget the share: the join goes on", async () => {
    try {
      const left: string[] = [];
      const { synced, calls } = await waitingJoin({
        stopSyncing: false,
        onJoinCancelled: (id) => left.push(id),
      });
      const reads = calls.filter((c) => c === "share.state").length;
      await act(async () => seen.current?.cancel());
      await settle();
      expect(left).toEqual([]);
      expect(synced).toEqual([]);
      expect(seen.current?.notice).toBe("Couldn't cancel joining. Try again.");
      // Read again and joining once more.
      expect(calls.filter((c) => c === "share.state").length).toBe(reads + 1);
      expect(seen.current?.state.kind).toBe("joining");
    } finally {
      fake.on = false;
      fake.sync = true;
    }
  });

  test("Cancel on a live document that isn't joining leaves nothing", async () => {
    fake.on = true;
    try {
      const { calls } = harness("live");
      await settle();
      await act(async () => seen.current?.cancel());
      await settle();
      expect(calls).not.toContain("share.stopSyncing");
    } finally {
      fake.on = false;
    }
  });
});
