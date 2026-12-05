import { describe, expect, it } from "bun:test";

import { ClientLocks } from "@/lib/sync/client-locks";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

const name = (client: number) => `tinydocy-client/doc/${client}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ClientLocks (#422)", () => {
  it("gives each id to one session on the device until it releases", async () => {
    const device = new FakeLocks();
    const first = new ClientLocks("doc", device);
    const second = new ClientLocks("doc", device);
    expect(await first.claim(7)).toBe(true);
    expect(await first.claim(7)).toBe(true);
    expect(first.holds(7)).toBe(true);
    expect(await second.claim(7)).toBe(false);
    expect(second.holds(7)).toBe(false);
    // Another document's id of the same number is separate.
    expect(await new ClientLocks("other", device).claim(7)).toBe(true);
    first.release();
    await settle();
    expect(device.isHeld(name(7))).toBe(false);
    expect(first.holds(7)).toBe(false);
    // A refused claim is tried again.
    expect(await second.claim(7)).toBe(true);
  });

  it("claims nothing once released, and holds no lock granted after", async () => {
    const device = new FakeLocks();
    const locks = new ClientLocks("doc", device);
    const pending = locks.claim(1);
    locks.release();
    expect(await pending).toBe(false);
    expect(await locks.claim(2)).toBe(false);
    await settle();
    expect(device.isHeld(name(1))).toBe(false);
  });

  it("counts a lock manager that rejects a request as none", async () => {
    const locks = new ClientLocks("doc", {
      request: () =>
        Promise.reject(new DOMException("blocked", "SecurityError")) as never,
    });
    expect(locks.supported).toBe(true);
    expect(await locks.claim(1)).toBe(false);
    expect(locks.supported).toBe(false);
    expect(await locks.claim(2)).toBe(false);
  });

  it("claims nothing without Web Locks", async () => {
    const locks = new ClientLocks("doc", null);
    expect(await locks.claim(1)).toBe(false);
    expect(locks.holds(1)).toBe(false);
  });
});
