/**
 * P4.4a: `share.*` and `consent.*` in main. Off unless enabled; only the
 * holder window may act on a document; a window's calls are rate-limited;
 * consent comes first and only the consent window may answer it; the
 * identity moves on the first share, through the F2 rules.
 */
import { describe, expect, test } from "bun:test";

import { OpenDocRegistry } from "@/desktop/main/registry";
import type { ShareAssetsMain } from "@/desktop/main/share-assets";
import {
  ASSET_CALLS_PER_WINDOW,
  type AskConsent,
  type ConsentAnswer,
  ConsentBroker,
  createShareHandlers,
  SHARE_CALLS_PER_WINDOW,
} from "@/desktop/main/share-handlers";
import type { ShareServiceMain } from "@/desktop/main/share-service";
import {
  CONSENT_WINDOW_CHANNELS,
  type ConsentDetails,
  type ConsentImages,
  calls,
  channelAllowed,
} from "@/desktop/shared/ipc-contract";
import { SHARE_CLIENT_SCHEMA } from "@/desktop/shared/limits";
import { CLIENT_SCHEMA } from "@/lib/schema-version";

const DOC = "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const WINDOW = 1;
const OTHER = 2;
const CONSENT_WINDOW = 9;
const LIMITS = {
  mode: "on" as const,
  maxAssetBytes: 2_097_152,
  maxShareAssetBytes: 26_214_400,
  maxShareAssets: 300,
};

function setup(
  options: {
    enabled?: boolean;
    identity?: string | null;
    docBytes?: number;
    answers?: ConsentAnswer[];
    assets?: ShareAssetsMain;
    /** The server's switch as it last answered (`knownShares`). */
    knownShares?: boolean | null;
  } = {},
) {
  const registry = new OpenDocRegistry();
  registry.claim(DOC, WINDOW);
  const stored = { identity: options.identity ?? null };
  const begun: string[] = [];
  const replies: unknown[] = [];
  const call = async (op: string, args: { json?: string }) => {
    switch (op) {
      case "getRemote":
        return null;
      case "readIdentity":
        return stored.identity;
      case "writeIdentity":
        stored.identity = args.json ?? null;
        return null;
      case "shareSize":
        return {
          title: "Q4 plan",
          docBytes: options.docBytes ?? 1000,
          imageBytes: 0,
        };
      default:
        throw new Error(`unexpected ${op}`);
    }
  };
  const infoCalls: number[] = [];
  const service = {
    knownShares: () => options.knownShares ?? null,
    info: async () => {
      infoCalls.push(1);
      return {
        ok: true,
        value: {
          shares: true,
          maxDocBytes: 2_000_000,
          minClientSchema: 3,
          assets: LIMITS,
        },
      };
    },
    begin: async (docId: string) => {
      begun.push(docId);
      return {
        ok: true,
        value: {
          server: "wss://s",
          documentName: "share:x",
          role: "edit",
          token: "t",
        },
      };
    },
    cancel: async () => undefined,
  } as unknown as ShareServiceMain;
  const broker = new ConsentBroker();
  const shown: ConsentDetails[] = [];
  const askConsent: AskConsent = async (_windowId, details, answer) => {
    shown.push(details);
    broker.register(CONSENT_WINDOW, details, answer);
    for (const value of options.answers ?? [{ accept: false }]) {
      const reply = await broker.answer(CONSENT_WINDOW, value);
      replies.push(reply);
      if (reply.ok) break;
    }
    broker.forget(CONSENT_WINDOW);
  };
  const handlers = createShareHandlers({
    registry,
    call: call as never,
    service,
    assets: options.assets,
    enabled: options.enabled ?? true,
    protection: () => "os_keychain",
    askConsent,
    now: () => 0,
  });
  return { handlers, broker, stored, begun, replies, shown, infoCalls };
}

describe("share.* gates", () => {
  test("off unless enabled", async () => {
    const { handlers } = setup({ enabled: false });
    expect(await handlers.info(WINDOW)).toMatchObject({
      ok: false,
      error: { code: "shares_off" },
    });
    expect(await handlers.start(WINDOW, { docId: DOC })).toMatchObject({
      ok: false,
      error: { code: "shares_off" },
    });
  });

  test("share.info asks the server nothing: opening a document stays offline", async () => {
    const before = setup();
    expect(await before.handlers.info(WINDOW)).toEqual({
      ok: true,
      value: { enabled: true, shares: true, protection: "os_keychain" },
    });
    expect(before.infoCalls).toEqual([]);
    // Once Share has found sharing off on the server, the button says so.
    const off = setup({ knownShares: false });
    expect(await off.handlers.info(WINDOW)).toMatchObject({
      ok: true,
      value: { enabled: true, shares: false },
    });
    expect(off.infoCalls).toEqual([]);
  });

  test("only the window that holds the document", async () => {
    const { handlers, begun } = setup({
      answers: [{ accept: true, name: "Ana" }],
    });
    for (const run of [
      () => handlers.start(OTHER, { docId: DOC }),
      () => handlers.links(OTHER, { docId: DOC }),
      () => handlers.stop(OTHER, { docId: DOC }),
      () => handlers.connection(OTHER, { docId: DOC }),
    ])
      expect(await run()).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
    expect(begun).toEqual([]);
  });

  test("a window's share calls are rate-limited", async () => {
    const { handlers } = setup();
    for (let i = 0; i < SHARE_CALLS_PER_WINDOW; i++)
      expect((await handlers.state(WINDOW, { docId: DOC })).ok).toBe(true);
    expect(await handlers.state(WINDOW, { docId: DOC })).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    expect((await handlers.state(OTHER, { docId: DOC })).ok).toBe(false);
  });
});

describe("consent first", () => {
  test("Cancel starts nothing", async () => {
    const { handlers, begun, stored } = setup();
    expect(await handlers.start(WINDOW, { docId: DOC })).toEqual({
      ok: true,
      value: { started: false, connection: null },
    });
    expect(begun).toEqual([]);
    expect(stored.identity).toBeNull();
  });

  test("Share moves the asked name with the window's colour, then begins", async () => {
    const { handlers, begun, stored } = setup({
      answers: [{ accept: true, name: "  Ana  Lima " }],
    });
    const result = await handlers.start(WINDOW, {
      docId: DOC,
      identity: { name: "Gentle Bear", color: "#4db6ac" },
    });
    expect(result).toMatchObject({ ok: true, value: { started: true } });
    expect(begun).toEqual([DOC]);
    expect(JSON.parse(stored.identity ?? "")).toEqual({
      name: "Ana Lima",
      color: "#4DB6AC",
    });
  });

  test("a name F2 refuses keeps the window open for another try", async () => {
    const { handlers, replies, stored } = setup({
      answers: [
        { accept: true, name: "‮\u0000" },
        { accept: true, name: "Sam" },
      ],
    });
    const result = await handlers.start(WINDOW, { docId: DOC });
    expect(replies[0]).toMatchObject({
      ok: false,
      error: { code: "invalid_argument" },
    });
    expect(result).toMatchObject({ ok: true, value: { started: true } });
    expect(JSON.parse(stored.identity ?? "").name).toBe("Sam");
  });

  test("an identity already in the library is kept", async () => {
    const before = '{"name":"Kept","color":"#E57373"}';
    const { handlers, stored } = setup({
      identity: before,
      answers: [{ accept: true }],
    });
    await handlers.start(WINDOW, {
      docId: DOC,
      identity: { name: "Other", color: "#64B5F6" },
    });
    expect(stored.identity).toBe(before);
  });

  test("a document over the server's cap can't be shared", async () => {
    const { handlers, begun, replies } = setup({
      docBytes: 3_000_000,
      answers: [{ accept: true, name: "Ana" }, { accept: false }],
    });
    expect(await handlers.start(WINDOW, { docId: DOC })).toEqual({
      ok: true,
      value: { started: false, connection: null },
    });
    expect(replies[0]).toMatchObject({
      ok: false,
      error: { code: "document_too_large" },
    });
    expect(begun).toEqual([]);
  });

  test("a second start from the window while the first asks is refused at once", async () => {
    const { handlers, begun } = setup({
      answers: [{ accept: true, name: "Ana" }],
    });
    const [first, second] = await Promise.all([
      handlers.start(WINDOW, { docId: DOC }),
      handlers.start(WINDOW, { docId: DOC }),
    ]);
    expect(first).toMatchObject({ ok: true, value: { started: true } });
    expect(second).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(begun).toEqual([DOC]);
  });

  test("only the open consent window may read or answer", async () => {
    const broker = new ConsentBroker();
    expect(broker.info(CONSENT_WINDOW)).toMatchObject({ ok: false });
    expect(await broker.answer(WINDOW, { accept: true })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});

describe("the contract", () => {
  test("the consent window gets its own channels only; nobody else gets them", () => {
    for (const channel of Object.keys(calls))
      expect(channelAllowed("consent", channel)).toBe(
        CONSENT_WINDOW_CHANNELS.includes(channel),
      );
    for (const kind of ["document", "settings"] as const) {
      expect(channelAllowed(kind, "consent.answer")).toBe(false);
      expect(channelAllowed(kind, "consent.info")).toBe(false);
    }
    expect(channelAllowed("settings", "share.start")).toBe(false);
    expect(channelAllowed("document", "share.start")).toBe(true);
  });

  test("the share schema mirrors the client schema", () => {
    expect(SHARE_CLIENT_SCHEMA).toBe(CLIENT_SCHEMA);
  });

  test("guards refuse a bad document id or identity", () => {
    expect(calls["share.start"].req({ docId: "not-a-uuid" })).toBe(false);
    expect(
      calls["share.start"].req({ docId: DOC, identity: { name: "x" } }),
    ).toBe(false);
    expect(calls["consent.answer"].req({ accept: "yes" })).toBe(false);
  });
});

describe("share.join (P4.5)", () => {
  const SHARE = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const target = {
    kind: "join" as const,
    shareId: SHARE,
    role: "edit" as const,
    secret: "x".repeat(22),
  };

  function joinSetup(
    options: {
      existing?: string | null;
      held?:
        | { kind: "mismatch" }
        | { kind: "held"; docId: string; trashed: boolean };
      /** Resolves the service join when the test says so. */
      gate?: Promise<void>;
      answer?: number;
      joined?:
        | { ok: true; value: { docId: string } }
        | { ok: false; code: string };
      remote?: Record<string, unknown> | null;
      docBytes?: number;
      /** `holdFirstJoinSync`: a join that never synced waits for it. */
      hold?: () => Promise<void>;
      connection?: unknown;
    } = {},
  ) {
    const registry = new OpenDocRegistry();
    registry.claim(DOC, WINDOW);
    const prompts: { message: string; detail?: string; buttons: string[] }[] =
      [];
    const joins: unknown[] = [];
    const restored: string[] = [];
    const service = {
      heldShare: async () =>
        options.held ??
        (options.existing
          ? { kind: "held", docId: options.existing, trashed: false }
          : { kind: "none" }),
      connection: async () =>
        options.connection ?? {
          ok: true,
          value: { server: "wss://s", documentName: "share:x" },
        },
      join: async (link: unknown) => {
        joins.push(link);
        await options.gate;
        return (
          options.joined ?? {
            ok: true,
            value: { docId: "new-doc", existing: false },
          }
        );
      },
    } as unknown as ShareServiceMain;
    const call = async (op: string, args?: unknown) => {
      if (op === "getRemote") return options.remote ?? null;
      if (op === "shareSize")
        return { title: "", docBytes: options.docBytes ?? 0, imageBytes: 0 };
      if (op === "restoreDoc") {
        restored.push((args as { id: string }).id);
        return { rev: 2, folderId: null };
      }
      throw new Error(`unexpected ${op}`);
    };
    const handlers = createShareHandlers({
      registry,
      call: call as never,
      service,
      enabled: true,
      protection: () => "os_keychain",
      askConsent: async () => undefined,
      askPrompt: async (_windowId, prompt) => {
        prompts.push(prompt);
        return options.answer ?? 0;
      },
      now: () => 0,
      holdFirstJoinSync: options.hold,
    });
    return { handlers, prompts, joins, restored };
  }

  test("asks before joining, then answers the new document", async () => {
    const { handlers, prompts, joins } = joinSetup();
    expect(await handlers.join(WINDOW, target)).toEqual({
      ok: true,
      value: { docId: "new-doc" },
    });
    expect(prompts.map((p) => p.message)).toEqual(["Join this live document?"]);
    expect(prompts[0]?.buttons).toEqual(["Join", "Cancel"]);
    expect(joins).toEqual([target]);
  });

  test("Cancel joins nothing", async () => {
    const { handlers, joins } = joinSetup({ answer: 1 });
    expect(await handlers.join(WINDOW, target)).toMatchObject({
      ok: false,
      error: { code: "cancelled" },
    });
    expect(joins).toEqual([]);
  });

  test("a share already here opens without asking", async () => {
    const { handlers, prompts, joins } = joinSetup({ existing: DOC });
    expect(await handlers.join(WINDOW, target)).toEqual({
      ok: true,
      value: { docId: DOC },
    });
    expect(prompts).toEqual([]);
    expect(joins).toEqual([]);
  });

  test("a share already here but in Trash is put back and opened", async () => {
    const { handlers, prompts, restored } = joinSetup({
      held: { kind: "held", docId: DOC, trashed: true },
    });
    expect(await handlers.join(WINDOW, target)).toEqual({
      ok: true,
      value: { docId: DOC },
    });
    expect(restored).toEqual([DOC]);
    expect(prompts).toEqual([]);
  });

  test("a link whose secret isn't the stored one is refused with words", async () => {
    const { handlers, prompts, joins } = joinSetup({
      held: { kind: "mismatch" },
    });
    expect(await handlers.join(WINDOW, target)).toMatchObject({
      ok: false,
      error: { code: "invalid_argument" },
    });
    expect(prompts.map((p) => p.detail)).toEqual([
      "It doesn't match the live document you already have. Ask for a new link.",
    ]);
    expect(joins).toEqual([]);
  });

  test("a second join of the same share while the first runs asks once and opens the same document", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { handlers, prompts, joins } = joinSetup({ gate });
    const first = handlers.join(WINDOW, target);
    const second = handlers.join(WINDOW, target);
    await Promise.resolve();
    open();
    expect(await first).toEqual({ ok: true, value: { docId: "new-doc" } });
    expect(await second).toEqual({ ok: true, value: { docId: "new-doc" } });
    expect(prompts).toHaveLength(1);
    expect(joins).toHaveLength(1);
  });

  test("a refused link says why and joins nothing", async () => {
    const { handlers, prompts, joins } = joinSetup();
    expect(
      await handlers.join(WINDOW, { kind: "refused", message: "Not a link." }),
    ).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(prompts).toEqual([
      {
        message: "TinyDocy can't open this link.",
        detail: "Not a link.",
        buttons: ["OK"],
      },
    ]);
    expect(joins).toEqual([]);
  });

  test("a failed join explains itself in words for its cause", async () => {
    for (const [code, words] of [
      ["sharing_stopped", "doesn't exist anymore"],
      ["not_found", "doesn't exist anymore"],
      ["offline", "Connect to the internet"],
      ["server_error", "again in a moment"],
    ] as const) {
      const { handlers, prompts } = joinSetup({ joined: { ok: false, code } });
      expect(await handlers.join(WINDOW, target)).toMatchObject({
        ok: false,
        error: { code },
      });
      expect(prompts.at(-1)?.detail).toContain(words);
    }
  });

  test("a joined document reads as joining until it stored the server's content", async () => {
    const remote = {
      shareId: SHARE,
      role: "edit",
      owner: false,
      status: "live",
      statusReason: null,
      received: false,
    };
    // The schema stamp (or anything else of its own) is stored, but
    // nothing from the server yet: still joining (#440 review).
    const empty = joinSetup({ remote, docBytes: 2 });
    expect(await empty.handlers.state(WINDOW, { docId: DOC })).toMatchObject({
      ok: true,
      value: { status: "joining" },
    });
    const viewOnly = joinSetup({ remote: { ...remote, status: "view_only" } });
    expect(await viewOnly.handlers.state(WINDOW, { docId: DOC })).toMatchObject(
      { ok: true, value: { status: "joining" } },
    );
    const synced = joinSetup({ remote: { ...remote, received: true } });
    expect(await synced.handlers.state(WINDOW, { docId: DOC })).toMatchObject({
      ok: true,
      value: { status: "live" },
    });
    // A paused or ended join keeps its stored status.
    const paused = joinSetup({
      remote: { ...remote, status: "paused", statusReason: "refused" },
    });
    expect(await paused.handlers.state(WINDOW, { docId: DOC })).toMatchObject({
      ok: true,
      value: { status: "paused" },
    });
    // The owner's own document never reads as joining.
    const owned = joinSetup({
      remote: { ...remote, owner: true },
      docBytes: 0,
    });
    expect(await owned.handlers.state(WINDOW, { docId: DOC })).toMatchObject({
      ok: true,
      value: { status: "live" },
    });
  });

  test("test builds hold a never-synced join's connection, nothing else", async () => {
    const remote = {
      shareId: SHARE,
      role: "edit",
      owner: false,
      status: "live",
      statusReason: null,
      received: false,
    };
    let release = () => {};
    let held = 0;
    const hold = () => {
      held++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const joining = joinSetup({ remote, hold });
    let answered = false;
    const pending = joining.handlers
      .connection(WINDOW, { docId: DOC })
      .then((answer) => {
        answered = true;
        return answer;
      });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(held).toBe(1);
    expect(answered).toBe(false);
    release();
    expect((await pending).ok).toBe(true);
    // Synced before, or the owner's: dials at once.
    for (const row of [
      { ...remote, received: true },
      { ...remote, owner: true },
    ]) {
      const other = joinSetup({ remote: row, hold });
      expect((await other.handlers.connection(WINDOW, { docId: DOC })).ok).toBe(
        true,
      );
    }
    expect(held).toBe(1);
  });

  test("off unless enabled, and rate-limited per window", async () => {
    const { handlers } = joinSetup({ existing: DOC });
    for (let i = 0; i < SHARE_CALLS_PER_WINDOW; i++)
      expect((await handlers.join(WINDOW, target)).ok).toBe(true);
    expect(await handlers.join(WINDOW, target)).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    const off = setup({ enabled: false });
    expect(await off.handlers.join(WINDOW, target)).toMatchObject({
      ok: false,
      error: { code: "shares_off" },
    });
  });

  test("the guard refuses anything but a bounded string", () => {
    const guard = calls["share.join"].req;
    expect(guard({ url: "https://tiny.docs.plus/s/x#e=y" })).toBe(true);
    expect(guard({ url: 42 })).toBe(false);
    expect(guard({ url: "x".repeat(5000) })).toBe(false);
    expect(guard({})).toBe(false);
  });
});

describe("images (P4.4d)", () => {
  const HEX = "a".repeat(64);
  function fakeAssets(check: Partial<ConsentImages> = {}) {
    const uploads: string[][] = [];
    const downloads: string[][] = [];
    const assets = {
      precheck: async (hexes: readonly string[]) => ({
        count: hexes.length,
        bytes: 1_000,
        missing: 0,
        overLimit: 0,
        ...LIMITS,
        ...check,
      }),
      upload: async (_docId: string, hexes: readonly string[]) => {
        uploads.push([...hexes]);
        return { total: 1, uploaded: 1, missingLocal: 0, refused: null };
      },
      download: async (_docId: string, hexes: readonly string[]) => {
        downloads.push([...hexes]);
        return hexes.map((hex) => ({ hex, outcome: "stored" as const }));
      },
    } as unknown as ShareAssetsMain;
    return { assets, uploads, downloads };
  }

  test("the consent sheet gets the pre-check for the window's images", async () => {
    const { assets } = fakeAssets({ missing: 1 });
    const { handlers, shown, begun } = setup({
      identity: JSON.stringify({ name: "Ana", color: "#E57373" }),
      answers: [{ accept: true }],
      assets,
    });
    await handlers.start(WINDOW, { docId: DOC, hexes: [HEX, HEX] });
    expect(shown[0]?.images).toEqual({
      count: 2,
      bytes: 1_000,
      missing: 1,
      overLimit: 0,
      ...LIMITS,
    });
    expect(shown[0]?.imageBytes).toBe(1_000);
    // Missing images never stop a share.
    expect(begun).toEqual([DOC]);
  });

  test("images over the server's limits can't be shared, even if the sheet is bypassed", async () => {
    const { assets } = fakeAssets({ bytes: 30_000_000 });
    const { handlers, replies, begun } = setup({
      identity: JSON.stringify({ name: "Ana", color: "#E57373" }),
      answers: [{ accept: true }],
      assets,
    });
    const started = await handlers.start(WINDOW, { docId: DOC, hexes: [HEX] });
    expect(replies[0]).toMatchObject({
      ok: false,
      error: { code: "too_large" },
    });
    expect(started).toEqual({
      ok: true,
      value: { started: false, connection: null },
    });
    expect(begun).toEqual([]);
  });

  test("no image refs: no pre-check", async () => {
    const { assets } = fakeAssets();
    const { handlers, shown } = setup({ assets });
    await handlers.start(WINDOW, { docId: DOC });
    expect(shown[0]?.images).toBeNull();
  });

  test("uploads and downloads only for the holder, on their own budget", async () => {
    const { assets, uploads, downloads } = fakeAssets();
    const { handlers } = setup({ assets });
    expect(
      await handlers.syncAssets(OTHER, { docId: DOC, hexes: [HEX] }),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(
      await handlers.syncAssets(WINDOW, { docId: DOC, hexes: [HEX] }),
    ).toMatchObject({ ok: true, value: { uploaded: 1 } });
    expect(
      await handlers.fetchAssets(WINDOW, { docId: DOC, hexes: [HEX] }),
    ).toEqual({ ok: true, value: [{ hex: HEX, outcome: "stored" }] });
    expect(uploads).toEqual([[HEX]]);
    expect(downloads).toEqual([[HEX]]);
    // Spending the image budget leaves the share calls alone.
    for (let i = 2; i < ASSET_CALLS_PER_WINDOW; i++)
      await handlers.fetchAssets(WINDOW, { docId: DOC, hexes: [HEX] });
    expect(
      await handlers.fetchAssets(WINDOW, { docId: DOC, hexes: [HEX] }),
    ).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect((await handlers.state(WINDOW, { docId: DOC })).ok).toBe(true);
  });

  test("off without sharing or an uploader", async () => {
    const { handlers } = setup({ enabled: false, assets: fakeAssets().assets });
    expect(
      await handlers.fetchAssets(WINDOW, { docId: DOC, hexes: [] }),
    ).toMatchObject({ ok: false, error: { code: "shares_off" } });
    const bare = setup();
    expect(
      await bare.handlers.syncAssets(WINDOW, { docId: DOC, hexes: [] }),
    ).toMatchObject({ ok: false, error: { code: "shares_off" } });
  });

  test("the guards take only hex digests, and a bounded batch", () => {
    const sync = calls["share.syncAssets"].req;
    const fetch = calls["share.fetchAssets"].req;
    expect(sync({ docId: DOC, hexes: [HEX] })).toBe(true);
    expect(sync({ docId: DOC, hexes: ["../x"] })).toBe(false);
    expect(sync({ docId: DOC, hexes: [HEX.toUpperCase()] })).toBe(false);
    expect(fetch({ docId: DOC, hexes: new Array(500).fill(HEX) })).toBe(true);
    expect(fetch({ docId: DOC, hexes: new Array(501).fill(HEX) })).toBe(false);
    expect(calls["share.start"].req({ docId: DOC, hexes: ["nope"] })).toBe(
      false,
    );
  });
});
