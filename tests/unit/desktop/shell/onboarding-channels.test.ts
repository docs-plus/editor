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
  state: { playgroundId: string | null; firstRunDone: boolean };
  onboardingOff?: boolean;
}) {
  const calls: Array<{ op: string; args: unknown }> = [];
  const call = (async (op: string, args: unknown) => {
    calls.push({ op, args });
    return op === "onboarding" ? opts.state : null;
  }) as StorageCall;
  const { handlers } = createDocHandlers({
    registry: new OpenDocRegistry(),
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test-build",
    onboardingOff: opts.onboardingOff,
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
      value: { firstRun: true, playgroundId: PLAYGROUND },
    });
    expect(calls).toEqual([
      { op: "onboarding", args: { ensurePlayground: true } },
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
      value: { firstRun: false, playgroundId: null },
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

  test("only document windows may call them", () => {
    expect(channelAllowed("document", "onboarding.state")).toBe(true);
    expect(channelAllowed("settings", "onboarding.state")).toBe(false);
    expect(channelAllowed("settings", "onboarding.done")).toBe(false);
  });
});
