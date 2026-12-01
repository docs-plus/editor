import { describe, expect, it } from "bun:test";

import { getSandboxPlace, setSandboxPlace } from "@/lib/library/sandbox-place";

describe("the sandbox's place (M21)", () => {
  it("is set while the sandbox is mounted and cleared by its unregister", () => {
    expect(getSandboxPlace()).toBeNull();
    const place = { getCopy: () => null };
    const unregister = setSandboxPlace(place);
    expect(getSandboxPlace()).toBe(place);
    unregister();
    expect(getSandboxPlace()).toBeNull();
  });

  it("an old unregister never clears a newer place", () => {
    const first = { getCopy: () => null };
    const second = { getCopy: () => null };
    const unregisterFirst = setSandboxPlace(first);
    const unregisterSecond = setSandboxPlace(second);
    // A remount registers the new one before the old cleanup runs.
    unregisterFirst();
    expect(getSandboxPlace()).toBe(second);
    unregisterSecond();
    expect(getSandboxPlace()).toBeNull();
  });
});
