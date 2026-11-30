/**
 * OB1: `onboarding.state` and `onboarding.done` (onboarding design §1.1).
 */
import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { channelAllowed } from "@/desktop/shared/ipc-contract";

const PLAYGROUND = "0f8fad5b-d9cb-469f-a165-70867728950e";

function setup(opts: {
  state: {
    playgroundId: string | null;
    firstRunDone: boolean;
    lastSeenVersion?: string | null;
  };
  onboardingOff?: boolean;
  version?: string;
  openWhatsNew?: () => void;
}) {
  const calls: Array<{ op: string; args: unknown }> = [];
  const call = (async (op: string, args: unknown) => {
    calls.push({ op, args });
    return op === "onboarding"
      ? { lastSeenVersion: null, ...opts.state }
      : null;
  }) as StorageCall;
  const { handlers } = createDocHandlers({
    registry: new OpenDocRegistry(),
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test-build",
    onboardingOff: opts.onboardingOff,
    appVersion: () => opts.version ?? "1.4.0",
    notesVersions: () => ["1.4.0", "1.4.1"],
    settings: opts.openWhatsNew
      ? ({ openWhatsNew: opts.openWhatsNew } as never)
      : undefined,
  });
  return { handlers, calls };
}

describe("onboarding channels", () => {
  test("a new library: the first run, over a Playground main made", async () => {
    const { handlers, calls } = setup({
      state: { playgroundId: PLAYGROUND, firstRunDone: false },
    });
    expect(await handlers["onboarding.state"](1, {})).toEqual({
      ok: true,
      value: { firstRun: true, playgroundId: PLAYGROUND, whatsNew: null },
    });
    // The first run starts counting releases from this one.
    expect(calls).toEqual([
      { op: "onboarding", args: { ensurePlayground: true } },
      { op: "setLastSeenVersion", args: { version: "1.4.0" } },
    ]);
  });

  test("no first run once answered, nor without a Playground (read-only)", async () => {
    for (const state of [
      { playgroundId: PLAYGROUND, firstRunDone: true },
      { playgroundId: null, firstRunDone: false },
    ]) {
      const { handlers } = setup({ state });
      const answer = await handlers["onboarding.state"](1, {});
      expect(answer).toMatchObject({ ok: true, value: { firstRun: false } });
    }
  });

  test("the test hook turns both off without asking storage", async () => {
    const { handlers, calls } = setup({
      state: { playgroundId: PLAYGROUND, firstRunDone: false },
      onboardingOff: true,
    });
    expect(await handlers["onboarding.state"](1, {})).toEqual({
      ok: true,
      value: { firstRun: false, playgroundId: null, whatsNew: null },
    });
    expect(calls).toEqual([]);
  });

  test("onboarding.done sets the flag; junk arguments are refused", async () => {
    const { handlers, calls } = setup({
      state: { playgroundId: PLAYGROUND, firstRunDone: false },
    });
    expect(await handlers["onboarding.done"](1, {})).toEqual({
      ok: true,
      value: null,
    });
    expect(calls).toEqual([{ op: "setFirstRunDone", args: {} }]);
    expect((await handlers["onboarding.done"](1, { x: 1 })).ok).toBe(false);
  });

  test("a minor release names the pill; seen only once it showed (OB3)", async () => {
    const { handlers, calls } = setup({
      state: {
        playgroundId: PLAYGROUND,
        firstRunDone: true,
        lastSeenVersion: "1.3.2",
      },
    });
    expect(await handlers["onboarding.state"](1, {})).toMatchObject({
      ok: true,
      value: { whatsNew: "1.4" },
    });
    expect(calls.map((c) => c.op)).toEqual(["onboarding"]);
    expect(await handlers["onboarding.whatsNewShown"](1, {})).toEqual({
      ok: true,
      value: null,
    });
    expect(calls.at(-1)).toEqual({
      op: "setLastSeenVersion",
      args: { version: "1.4.0" },
    });
  });

  test("one pill per launch: the second window to ask gets none (OB3)", async () => {
    const { handlers } = setup({
      state: {
        playgroundId: PLAYGROUND,
        firstRunDone: true,
        lastSeenVersion: "1.3.2",
      },
    });
    expect(await handlers["onboarding.state"](1, {})).toMatchObject({
      value: { whatsNew: "1.4" },
    });
    expect(await handlers["onboarding.state"](2, {})).toMatchObject({
      value: { whatsNew: null },
    });
  });

  test("a patch is marked seen with no pill (OB3)", async () => {
    const { handlers, calls } = setup({
      state: {
        playgroundId: PLAYGROUND,
        firstRunDone: true,
        lastSeenVersion: "1.4.0",
      },
      version: "1.4.1",
    });
    expect(await handlers["onboarding.state"](1, {})).toMatchObject({
      value: { whatsNew: null },
    });
    expect(calls.at(-1)?.op).toBe("setLastSeenVersion");
  });

  test("the pill's What's New opens Help › What's New (OB3)", async () => {
    let opened = 0;
    const { handlers } = setup({
      state: { playgroundId: PLAYGROUND, firstRunDone: true },
      openWhatsNew: () => {
        opened += 1;
      },
    });
    expect((await handlers["onboarding.openWhatsNew"](1, {})).ok).toBe(true);
    expect(opened).toBe(1);
  });

  test("only document windows may call them", () => {
    expect(channelAllowed("document", "onboarding.state")).toBe(true);
    expect(channelAllowed("settings", "onboarding.state")).toBe(false);
    expect(channelAllowed("settings", "onboarding.done")).toBe(false);
    expect(channelAllowed("document", "onboarding.openWhatsNew")).toBe(true);
    expect(channelAllowed("settings", "onboarding.whatsNewShown")).toBe(false);
  });
});
