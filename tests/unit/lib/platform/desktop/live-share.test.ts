/**
 * P4.4b: the renderer's share flow. Cancel publishes nothing; the link
 * exists only after the upload syncs and main commits; any failure, abort
 * or timeout cancels the pending share; a live document's driver dials with
 * main's token and persists through `share.setStatus`.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";

import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { closeSignal } from "@/lib/platform/desktop/hocus-sync-attachment";
import {
  assetAvailableHex,
  imageRefusalNotice,
  leftJoining,
  mayAddImage,
  openLive,
  resetShare,
  shareFailedNotice,
  startShare,
  syncLiveAssets,
  UPLOAD_TIMEOUT_MS,
} from "@/lib/platform/desktop/live-share";
import type { SyncSignal } from "@/lib/platform/sync-attachment";
import { LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

type ProviderModule = typeof import("@hocuspocus/provider");
// Earlier files in the process may leave the provider mocked; the
// attachment tests need the real one. Restored in afterAll (copied,
// because `mock.module` patches namespaces in place).
const previousProvider: ProviderModule = {
  ...(await import("@hocuspocus/provider")),
};
// A query suffix loads the same file outside `mock.module` and the cache.
const realProvider: ProviderModule = await import(
  `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked=${crypto.randomUUID()}`
);
mock.module("@hocuspocus/provider", () => realProvider);
afterAll(() => {
  mock.module("@hocuspocus/provider", () => previousProvider);
});

const DOC = "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const CONNECTION = {
  server: "wss://s.test",
  documentName: "share:x",
  role: "edit" as const,
  token: "tok",
};

function fakeClock() {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    now: () => now,
    setTimer(ms: number, run: () => void) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers])
        if (timer.at <= now) {
          timers.delete(timer);
          timer.run();
        }
    },
  };
}

type Attached = {
  onSignal: (s: SyncSignal) => void;
  detached: boolean;
  token: string;
};

function setup(answers: Record<string, unknown>) {
  const calls: { channel: string; args: unknown }[] = [];
  const attached: Attached[] = [];
  const clock = fakeClock();
  const invoke = (async (channel: string, args: unknown) => {
    calls.push({ channel, args });
    const answer = answers[channel];
    return answer === undefined ? { ok: true, value: null } : answer;
  }) as never;
  const attachment = {
    attach(options: { onSignal: (s: SyncSignal) => void; token: string }) {
      const entry: Attached = {
        onSignal: options.onSignal,
        detached: false,
        token: options.token,
      };
      attached.push(entry);
      return () => {
        entry.detached = true;
      };
    },
  };
  const doc = new Y.Doc();
  const target = { docId: DOC, doc, awareness: new Awareness(doc) };
  const deps = {
    invoke,
    attachment: attachment as never,
    clock,
    random: () => 0.5,
  };
  const channels = () => calls.map((call) => call.channel);
  return { deps, target, attached, clock, channels, calls };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const STARTED = {
  ok: true,
  value: { started: true, connection: CONNECTION },
};

describe("startShare", () => {
  test("Cancel in the consent window publishes nothing and attaches nothing", async () => {
    const { deps, target, attached, channels } = setup({
      "share.start": { ok: true, value: { started: false, connection: null } },
    });
    expect(await startShare(deps, target)).toEqual({ kind: "declined" });
    expect(attached).toEqual([]);
    expect(channels()).toEqual(["share.start"]);
  });

  test("upload, then commit: live with the share id", async () => {
    const { deps, target, attached, channels } = setup({
      "share.start": STARTED,
      "share.commit": { ok: true, value: { shareId: "abc" } },
    });
    const outcome = startShare(deps, target);
    await tick();
    expect(attached[0]?.token).toBe("tok");
    attached[0]?.onSignal({ type: "SYNCED", role: "edit" });
    expect(await outcome).toEqual({ kind: "live", shareId: "abc" });
    expect(attached[0]?.detached).toBe(true);
    expect(channels()).toEqual(["share.start", "share.commit"]);
  });

  test("a refusal, a drop, an abort or a timeout cancels the pending share", async () => {
    for (const end of ["refused", "drop", "abort", "timeout"] as const) {
      const { deps, target, attached, clock, channels } = setup({
        "share.start": STARTED,
      });
      const abort = new AbortController();
      const outcome = startShare(deps, target, { signal: abort.signal });
      await tick();
      if (end === "refused")
        attached[0]?.onSignal({
          type: "REFUSED",
          reason: "document_too_large",
        });
      if (end === "drop") attached[0]?.onSignal({ type: "SOCKET_DOWN" });
      if (end === "abort") abort.abort();
      if (end === "timeout") clock.advance(UPLOAD_TIMEOUT_MS);
      const result = await outcome;
      expect(result.kind).toBe("failed");
      expect(channels()).toEqual(["share.start", "share.cancel"]);
      expect(attached[0]?.detached).toBe(true);
    }
  });

  test("a commit main refuses cancels too", async () => {
    const { deps, target, attached, channels } = setup({
      "share.start": STARTED,
      "share.commit": {
        ok: false,
        error: { code: "offline", retryable: true },
      },
    });
    const outcome = startShare(deps, target);
    await tick();
    attached[0]?.onSignal({ type: "SYNCED", role: "edit" });
    expect(await outcome).toEqual({ kind: "failed", code: "offline" });
    expect(channels()).toEqual(["share.start", "share.commit", "share.cancel"]);
  });
});

describe("resetShare", () => {
  test("the new pending share uploads, then commits; a drop cancels it", async () => {
    const good = setup({
      "share.reset": { ok: true, value: CONNECTION },
      "share.commit": { ok: true, value: { shareId: "new" } },
    });
    const outcome = resetShare(good.deps, good.target);
    await tick();
    good.attached[0]?.onSignal({ type: "SYNCED", role: "edit" });
    expect(await outcome).toEqual({ kind: "live", shareId: "new" });
    expect(good.channels()).toEqual(["share.reset", "share.commit"]);

    const bad = setup({ "share.reset": { ok: true, value: CONNECTION } });
    const dropped = resetShare(bad.deps, bad.target);
    await tick();
    bad.attached[0]?.onSignal({ type: "SOCKET_DOWN" });
    expect((await dropped).kind).toBe("failed");
    expect(bad.channels()).toEqual(["share.reset", "share.cancel"]);
  });
});

describe("openLive", () => {
  test("a Local or pending document gets no driver", async () => {
    for (const state of [null, { status: "pending", statusReason: null }]) {
      const { deps, target } = setup({
        "share.state": { ok: true, value: state },
      });
      expect(await openLive(deps, target, () => {})).toBeNull();
    }
  });

  test("a live document dials with main's token and persists a pause", async () => {
    const { deps, target, attached, calls } = setup({
      "share.state": {
        ok: true,
        value: {
          shareId: "x",
          role: "edit",
          owner: true,
          status: "live",
          statusReason: null,
        },
      },
      "share.connection": { ok: true, value: CONNECTION },
    });
    const driver = await openLive(deps, target, () => {});
    await tick();
    expect(attached[0]?.token).toBe("tok");
    attached[0]?.onSignal({ type: "REFUSED", reason: "schema_rejected" });
    expect(driver?.getState()).toMatchObject({
      kind: "paused",
      reason: "refused",
    });
    expect(calls.at(-1)).toEqual({
      channel: "share.setStatus",
      args: { docId: DOC, status: "paused", statusReason: "refused" },
    });
    driver?.stop();
  });
});

describe("openLive for a join (P4.5)", () => {
  test("a joined document without content starts Joining and goes live on its first sync", async () => {
    const { deps, target, attached } = setup({
      "share.state": {
        ok: true,
        value: {
          shareId: "x",
          role: "view",
          owner: false,
          status: "joining",
          statusReason: null,
        },
      },
      "share.connection": { ok: true, value: CONNECTION },
    });
    const seen: string[] = [];
    const driver = await openLive(deps, target, (state) =>
      seen.push(state.kind),
    );
    expect(driver?.getState().kind).toBe("joining");
    await tick();
    attached[0]?.onSignal({ type: "SYNCED", role: "view" });
    expect(driver?.getState()).toMatchObject({ kind: "view_only" });
    expect(seen).toContain("view_only");
    driver?.stop();
  });
});

describe("leaving Joining (#333 review)", () => {
  const joining: SyncState = {
    kind: "joining",
    connection: "connecting",
    attempt: 0,
  };
  test("a first sync, a cancelled join or a stop all end it; a pause before the sync doesn't", () => {
    expect(
      leftJoining(joining, { kind: "live", connection: "online", attempt: 0 }),
    ).toBe(true);
    expect(
      leftJoining(joining, { kind: "view_only", forkedEdits: false }),
    ).toBe(true);
    // JOIN_CANCELLED, Keep as Local or the share stopped during the sync.
    expect(leftJoining(joining, LOCAL)).toBe(true);
    const pausedEarly = {
      kind: "paused",
      reason: "offline",
      joining: true,
    } as unknown as SyncState;
    expect(leftJoining(joining, pausedEarly)).toBe(false);
    expect(leftJoining(pausedEarly, LOCAL)).toBe(true);
    expect(
      leftJoining({ kind: "live", connection: "online", attempt: 0 }, LOCAL),
    ).toBe(false);
  });

  test("Cancel join while Joining reaches Local through the driver", async () => {
    const { deps, target } = setup({
      "share.state": {
        ok: true,
        value: {
          shareId: "x",
          role: "edit",
          owner: false,
          status: "joining",
          statusReason: null,
        },
      },
      "share.connection": { ok: true, value: CONNECTION },
    });
    const seen: SyncState[] = [];
    const driver = await openLive(deps, target, (state) => seen.push(state));
    driver?.dispatch({ type: "JOIN_CANCELLED" });
    expect(driver?.getState()).toEqual(LOCAL);
    expect(
      leftJoining(
        { kind: "joining", connection: "connecting", attempt: 0 },
        seen.at(-1) as SyncState,
      ),
    ).toBe(true);
    driver?.stop();
  });
});

describe("closeSignal", () => {
  test("only the server's own reasons and 1009 are refusals", () => {
    expect(closeSignal({ code: 4000, reason: "sharing_stopped" })).toEqual({
      type: "REFUSED",
      reason: "sharing_stopped",
    });
    expect(closeSignal({ code: 1009, reason: "" })).toEqual({
      type: "REFUSED",
      reason: "1009",
    });
    expect(closeSignal({ code: 1006, reason: "" })).toEqual({
      type: "SOCKET_DOWN",
    });
    expect(closeSignal({ code: 1000, reason: "Connection timeout" })).toEqual({
      type: "SOCKET_DOWN",
    });
  });
});

describe("detaching keeps the editor's Awareness (#309 review)", () => {
  test("this person's state and the editor's observers survive attach and detach", async () => {
    const { hocusSyncAttachment } = await import(
      "@/lib/platform/desktop/hocus-sync-attachment"
    );
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalStateField("user", { name: "Ana" });
    const seen: string[] = [];
    awareness.on("change", () => seen.push("change"));
    const detach = hocusSyncAttachment.attach({
      doc,
      awareness,
      // Nothing listens: the provider makes one attempt and gives up.
      serverUrl: "ws://127.0.0.1:9",
      name: "share:x",
      token: "t",
      role: "edit",
      onSignal: () => {},
    });
    detach();
    expect(awareness.getLocalState()).toEqual({ user: { name: "Ana" } });
    awareness.setLocalStateField("user", { name: "Ana L" });
    expect(seen.at(-1)).toBe("change");
    awareness.destroy();
  });

  test("the bridge carries other people's cursors in and takes them away on stop", async () => {
    const { bridgeAwareness } = await import(
      "@/lib/platform/desktop/hocus-sync-attachment"
    );
    const { applyAwarenessUpdate, encodeAwarenessUpdate } = await import(
      "y-protocols/awareness"
    );
    const doc = new Y.Doc();
    const editor = new Awareness(doc);
    editor.setLocalStateField("user", { name: "Ana" });
    const bridge = bridgeAwareness(editor, doc);
    expect(bridge.awareness.getLocalState()).toEqual({ user: { name: "Ana" } });
    editor.setLocalStateField("user", { name: "Ana L" });
    expect(bridge.awareness.getLocalState()).toEqual({
      user: { name: "Ana L" },
    });
    const other = new Awareness(new Y.Doc());
    other.setLocalStateField("user", { name: "Sam" });
    applyAwarenessUpdate(
      bridge.awareness,
      encodeAwarenessUpdate(other, [other.clientID]),
      "remote",
    );
    expect(editor.getStates().get(other.clientID)).toEqual({
      user: { name: "Sam" },
    });
    bridge.stop();
    bridge.awareness.destroy();
    expect(editor.getStates().has(other.clientID)).toBe(false);
    expect(editor.getLocalState()).toEqual({ user: { name: "Ana L" } });
    editor.destroy();
  });
});

const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);

/** Adds an image node with `asset:` src `hex` to the editor fragment. */
function addImage(doc: Y.Doc, hex: string) {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", formatAssetRef(hex as never));
  doc.getXmlFragment(EDITOR_FRAGMENT_NAME).push([image]);
}

describe("images (P4.4d)", () => {
  test("a share uploads the images before the document, and names them to the pre-check", async () => {
    const { deps, target, attached, channels, calls } = setup({
      "share.start": STARTED,
      "share.syncAssets": {
        ok: true,
        value: { total: 2, uploaded: 2, missingLocal: 0, refused: null },
      },
      "share.commit": { ok: true, value: { shareId: "abc" } },
    });
    addImage(target.doc, HEX_A);
    addImage(target.doc, HEX_B);
    addImage(target.doc, HEX_A);
    const outcome = startShare(deps, target);
    await tick();
    expect(channels()).toEqual(["share.start", "share.syncAssets"]);
    expect(calls[0]?.args).toMatchObject({ hexes: [HEX_A, HEX_B] });
    expect(calls[1]?.args).toEqual({
      docId: DOC,
      hexes: [HEX_A, HEX_B],
      recheck: true,
    });
    attached[0]?.onSignal({ type: "SYNCED", role: "edit" });
    expect(await outcome).toEqual({ kind: "live", shareId: "abc" });
  });

  test("a refused image upload cancels: the document never uploads", async () => {
    const { deps, target, attached, channels } = setup({
      "share.start": STARTED,
      "share.syncAssets": {
        ok: true,
        value: {
          total: 3,
          uploaded: 1,
          missingLocal: 0,
          refused: "asset_quota",
        },
      },
    });
    addImage(target.doc, HEX_A);
    expect(await startShare(deps, target)).toEqual({
      kind: "failed",
      code: "asset_quota",
    });
    expect(attached).toEqual([]);
    expect(channels()).toEqual([
      "share.start",
      "share.syncAssets",
      "share.cancel",
    ]);
    expect(shareFailedNotice("asset_quota")).toContain("over the server");
  });

  test("Cancel during the image upload cancels at once, before it ends (#343 review)", async () => {
    let finishUpload: (value: unknown) => void = () => {};
    const { deps, target, attached, channels } = setup({
      "share.start": STARTED,
    });
    const invoke = deps.invoke as (c: string, a: unknown) => Promise<unknown>;
    deps.invoke = (async (channel: string, args: unknown) => {
      if (channel === "share.syncAssets") {
        await invoke(channel, args);
        return new Promise((resolve) => {
          finishUpload = resolve;
        });
      }
      return invoke(channel, args);
    }) as never;
    addImage(target.doc, HEX_A);
    const abort = new AbortController();
    const outcome = startShare(deps, target, { signal: abort.signal });
    await tick();
    expect(channels()).toEqual(["share.start", "share.syncAssets"]);
    abort.abort();
    // Main is told at once; its in-flight PUTs then answer 410.
    expect(channels()).toEqual([
      "share.start",
      "share.syncAssets",
      "share.cancel",
    ]);
    finishUpload({
      ok: true,
      value: {
        total: 3,
        uploaded: 1,
        missingLocal: 0,
        refused: "sharing_stopped",
      },
    });
    expect(await outcome).toEqual({ kind: "failed", code: "cancelled" });
    expect(attached).toEqual([]);
    expect(channels().filter((c) => c === "share.cancel")).toHaveLength(1);
  });

  test("a document without images asks main for no upload", async () => {
    const { deps, target, attached, channels } = setup({
      "share.start": STARTED,
      "share.commit": { ok: true, value: { shareId: "abc" } },
    });
    const outcome = startShare(deps, target);
    await tick();
    attached[0]?.onSignal({ type: "SYNCED", role: "edit" });
    await outcome;
    expect(channels()).toEqual(["share.start", "share.commit"]);
  });

  test("reconcile sends the full set and reports a refusal", async () => {
    const { deps, target, calls } = setup({
      "share.syncAssets": {
        ok: true,
        value: {
          total: 1,
          uploaded: 0,
          missingLocal: 0,
          refused: "assets_disabled",
        },
      },
    });
    expect(await syncLiveAssets(deps.invoke, target)).toBeNull();
    expect(calls).toEqual([]);
    addImage(target.doc, HEX_A);
    const refused = await syncLiveAssets(deps.invoke, target);
    expect(refused).toBe("assets_disabled");
    expect(imageRefusalNotice(refused)).toContain("isn't taking new images");
    expect(imageRefusalNotice(null)).toBeNull();
  });

  test("asset_available carries one hash; anything else is ignored", () => {
    expect(
      assetAvailableHex(JSON.stringify({ t: "asset_available", h: HEX_A })),
    ).toBe(HEX_A);
    for (const payload of [
      "nope",
      JSON.stringify({ t: "asset_available", h: "XYZ" }),
      JSON.stringify({ t: "other", h: HEX_A }),
      JSON.stringify({ t: "asset_available", h: HEX_A.toUpperCase() }),
    ])
      expect(assetAvailableHex(payload)).toBeNull();
  });

  test("the live driver passes syncs and asset_available on", async () => {
    const synced: string[] = [];
    const available: string[] = [];
    const states: SyncState[] = [];
    const doc = new Y.Doc();
    let options: {
      onSignal: (s: SyncSignal) => void;
      onStateless?: (p: string) => void;
    } | null = null;
    const driver = await openLive(
      {
        invoke: (async (channel: string) =>
          channel === "share.state"
            ? {
                ok: true,
                value: {
                  shareId: "s",
                  role: "edit",
                  owner: true,
                  status: "live",
                  statusReason: null,
                },
              }
            : { ok: true, value: CONNECTION }) as never,
        attachment: {
          attach(given: never) {
            options = given;
            return () => {};
          },
        },
        clock: fakeClock(),
        random: () => 0.5,
      },
      { docId: DOC, doc, awareness: new Awareness(doc) },
      (state) => states.push(state),
      {
        onSynced: (role) => synced.push(role),
        onAssetAvailable: (hex) => available.push(hex),
      },
    );
    await tick();
    const attachedOptions = options as unknown as {
      onSignal: (s: SyncSignal) => void;
      onStateless: (p: string) => void;
    };
    attachedOptions.onSignal({ type: "SYNCED", role: "edit" });
    attachedOptions.onStateless(
      JSON.stringify({ t: "asset_available", h: HEX_B }),
    );
    attachedOptions.onStateless("{}");
    expect(synced).toEqual(["edit"]);
    expect(available).toEqual([HEX_B]);
    driver?.stop();
  });

  test("an update that adds an image ref is spotted without a tree walk", () => {
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    doc.getText("t").insert(0, "plain text, asset: but no ref");
    addImage(doc, HEX_A);
    expect(updates.map(mayAddImage)).toEqual([false, true]);
  });
});
