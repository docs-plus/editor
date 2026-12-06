/**
 * The stop-sharing key (W10, Q2 = a): `tinydocy-stop.1.<share id>.<owner
 * token>`, read strictly, never a URL.
 */
import { describe, expect, test } from "bun:test";

import {
  formatStopKey,
  parseStopKey,
  STOP_KEY_FILE_NAME,
  STOP_KEY_PREFIX,
  stopKeyFile,
} from "@/lib/sharing/stop-key";

const SHARE_ID = "7f3a1c2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f";
const OWNER = new Uint8Array(16).map((_, i) => i * 7);

describe("stop-sharing key", () => {
  test("round-trips, with whitespace around it ignored", () => {
    const key = formatStopKey(SHARE_ID, OWNER);
    expect(key.startsWith(STOP_KEY_PREFIX)).toBe(true);
    expect(key).not.toContain("/");
    const parsed = parseStopKey(`\n  ${key}  \n`);
    expect(parsed?.shareId).toBe(SHARE_ID);
    expect(Buffer.from(parsed?.ownerToken ?? "", "base64url")).toEqual(
      Buffer.from(OWNER),
    );
  });

  test("reads nothing else as a key", () => {
    const key = formatStopKey(SHARE_ID, OWNER);
    const token = key.slice(key.lastIndexOf(".") + 1);
    for (const text of [
      null,
      42,
      "",
      `https://tiny.docs.plus/s/${SHARE_ID}#o=${token}`,
      `tinydocy-stop.2.${SHARE_ID}.${token}`,
      `${STOP_KEY_PREFIX}${SHARE_ID.toUpperCase()}.${token}`,
      `${STOP_KEY_PREFIX}not-a-uuid.${token}`,
      `${STOP_KEY_PREFIX}${SHARE_ID}.${token}x`,
      `${STOP_KEY_PREFIX}${SHARE_ID}.${token.slice(0, -1)}B`,
      `${STOP_KEY_PREFIX}${SHARE_ID}`,
      `${key} extra`,
      `${STOP_KEY_PREFIX}${"a".repeat(300)}`,
    ])
      expect(parseStopKey(text)).toBeNull();
  });

  test("refuses to format a secret of the wrong size", () => {
    expect(() => formatStopKey(SHARE_ID, new Uint8Array(15))).toThrow();
    expect(() => formatStopKey("nope", OWNER)).toThrow();
  });

  test("the key file says what it is; its name carries no title", () => {
    const key = formatStopKey(SHARE_ID, OWNER);
    const text = stopKeyFile(key, "Q4 plan");
    expect(text).toContain("Keep it private, like a password.");
    expect(text.split("\n")).toContain(key);
    expect(
      parseStopKey(text.split("\n").find((l) => l.startsWith(STOP_KEY_PREFIX))),
    ).not.toBeNull();
    expect(STOP_KEY_FILE_NAME).not.toContain("Q4");
  });
});
