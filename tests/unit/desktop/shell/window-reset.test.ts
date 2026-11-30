/**
 * A window whose page starts over (a same-origin reload or a dead
 * renderer) gives back every document the old page held, in the registry
 * and in the worker, and keeps only the one main opened it for.
 */
import { describe, expect, test } from "bun:test";

import { OpenDocRegistry } from "@/desktop/main/registry";
import { resetWindow } from "@/desktop/main/window-reset";

const A = 1;
const B = 2;

function setup(own: string | null) {
  const registry = new OpenDocRegistry();
  const calls: string[] = [];
  const deps = {
    registry,
    forgetHello: (id: number) => calls.push(`hello w${id}`),
    forgetFlush: (id: number) => calls.push(`flush w${id}`),
    releaseOwner: (id: number) => calls.push(`owner w${id}`),
    docOf: (id: number) => (id === A ? own : null),
  };
  return { registry, calls, deps };
}

describe("resetWindow", () => {
  test("releases what the old page opened and keeps the window's own document", () => {
    const { registry, calls, deps } = setup("own");
    registry.claim("own", A);
    registry.claim("switched-to", A);
    registry.claim("renamed-headless", A);
    registry.claim("other", B);

    const released = resetWindow(A, deps);

    expect(released.sort()).toEqual(["own", "renamed-headless", "switched-to"]);
    expect(registry.holder("own")).toBe(A);
    expect(registry.holder("switched-to")).toBeUndefined();
    expect(registry.holder("renamed-headless")).toBeUndefined();
    expect(registry.holder("other")).toBe(B);
    // Another window can open what the old page held.
    expect(registry.claim("switched-to", B)).toEqual({ ok: true });
    expect(calls).toEqual(["hello w1", "flush w1", "owner w1"]);
  });

  test("a window with no document of its own keeps nothing", () => {
    const { registry, deps } = setup(null);
    registry.claim("doc", A);
    resetWindow(A, deps);
    expect(registry.entries()).toEqual([]);
  });

  test("its own document stays with another window that took it meanwhile", () => {
    const { registry, deps } = setup("own");
    registry.claim("own", B);
    resetWindow(A, deps);
    expect(registry.holder("own")).toBe(B);
  });
});
