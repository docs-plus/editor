/**
 * P4.0: `identity.get` and `identity.set`. Main checks every write with the
 * F2 rules before `meta('identity')` holds it; a stored value that no longer
 * passes reads as null; both windows may call them, rate-limited.
 */
import { describe, expect, test } from "bun:test";

import { createDocHandlers } from "@/desktop/main/doc-handlers";
import {
  parseStoredIdentity,
  validIdentity,
} from "@/desktop/main/identity-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  SETTINGS_LIMITS,
  SettingsLimits,
} from "@/desktop/main/settings-limits";
import { calls, channelAllowed } from "@/desktop/shared/ipc-contract";
import { CARET_COLORS } from "@/lib/user-identity";

function handlersWith(stored: { json: string | null; fail?: string }) {
  const writes: string[] = [];
  const call = async (op: string, args: { json?: string }) => {
    if (stored.fail) throw Object.assign(new Error("x"), { code: stored.fail });
    if (op === "readIdentity") return stored.json;
    if (op === "writeIdentity") {
      writes.push(args.json ?? "");
      stored.json = args.json ?? null;
      return null;
    }
    throw new Error(`unexpected ${op}`);
  };
  const { handlers } = createDocHandlers({
    registry: new OpenDocRegistry(),
    call: call as never,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "b",
  });
  return { handlers, writes };
}

describe("the F2 rules in main", () => {
  test("a name is cleaned, a colour must be the palette's", () => {
    expect(validIdentity({ name: "  Sam‮ \u0007", color: "#64b5f6" })).toEqual({
      name: "Sam",
      color: "#64B5F6",
    });
    expect(validIdentity({ name: "", color: CARET_COLORS[0] })).toBeNull();
    expect(
      validIdentity({ name: "x".repeat(33), color: CARET_COLORS[0] }),
    ).toBeNull();
    expect(validIdentity({ name: "Sam", color: "#123456" })).toBeNull();
    expect(validIdentity({ name: "Sam", color: "red" })).toBeNull();
    expect(validIdentity(null)).toBeNull();
    expect(validIdentity("Sam")).toBeNull();
  });

  test("a stored value that no longer passes reads as null", () => {
    expect(parseStoredIdentity(null)).toBeNull();
    expect(parseStoredIdentity("{")).toBeNull();
    expect(parseStoredIdentity('{"name":"","color":"#E57373"}')).toBeNull();
    expect(parseStoredIdentity('{"name":"Ana","color":"#E57373"}')).toEqual({
      name: "Ana",
      color: "#E57373",
    });
  });
});

describe("identity.* handlers", () => {
  test("get answers null until something is stored", async () => {
    const { handlers } = handlersWith({ json: null });
    expect(await handlers["identity.get"](1, {})).toEqual({
      ok: true,
      value: null,
    });
  });

  test("set stores the cleaned identity and get reads it back", async () => {
    const { handlers, writes } = handlersWith({ json: null });
    expect(
      await handlers["identity.set"](1, {
        name: " Quick  Otter ",
        color: "#4db6ac",
      }),
    ).toEqual({ ok: true, value: { name: "Quick Otter", color: "#4DB6AC" } });
    expect(writes).toEqual(['{"name":"Quick Otter","color":"#4DB6AC"}']);
    expect(await handlers["identity.get"](1, {})).toEqual({
      ok: true,
      value: { name: "Quick Otter", color: "#4DB6AC" },
    });
  });

  test("set refuses what F2 refuses and stores nothing", async () => {
    const { handlers, writes } = handlersWith({ json: null });
    for (const raw of [
      { name: "​‮", color: CARET_COLORS[0] },
      { name: "Sam", color: "#000000" },
      { name: "Sam" },
      { name: "Sam", color: CARET_COLORS[0], extra: true },
      { name: "x".repeat(321), color: CARET_COLORS[0] },
    ])
      expect((await handlers["identity.set"](1, raw)).ok).toBe(false);
    expect(writes).toEqual([]);
  });

  test("a storage refusal comes back as its code", async () => {
    const { handlers } = handlersWith({
      json: null,
      fail: "library_read_only",
    });
    const result = await handlers["identity.set"](1, {
      name: "Sam",
      color: CARET_COLORS[0],
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("library_read_only");
  });
});

describe("who may call", () => {
  test("both kinds of window; the guard caps the strings", () => {
    for (const channel of ["identity.get", "identity.set"]) {
      expect(channelAllowed("settings", channel)).toBe(true);
      expect(channelAllowed("document", channel)).toBe(true);
    }
    expect(calls["identity.set"].req({ name: "a", color: "#E57373" })).toBe(
      true,
    );
    expect(calls["identity.set"].req({ name: "a", color: "#E57373ff" })).toBe(
      false,
    );
  });

  test("writes are rate-limited per window", () => {
    const limits = new SettingsLimits(() => 0);
    const [limit] = SETTINGS_LIMITS["identity.set"] ?? [0];
    for (let i = 0; i < limit; i++)
      expect(limits.allow(1, "identity.set")).toBe(true);
    expect(limits.allow(1, "identity.set")).toBe(false);
    expect(limits.allow(2, "identity.set")).toBe(true);
  });
});
