/**
 * W10, seam S1: the web makes a share's secrets with WebCrypto, and they
 * must be exactly what desktop main (Node `hkdfSync`) and the server's
 * test helper derive, or a link made in a browser wouldn't open anywhere
 * else.
 */
import { describe, expect, spyOn, test } from "bun:test";

import * as node from "@/desktop/main/share-crypto";
import {
  authEditFrom,
  authViewFrom,
  keysFrom,
  linkSecret,
  makeShareKeys,
  SECRET_BYTES,
  sameSecret,
  viewFrom,
} from "@/lib/sharing/share-keys";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";

/** The frozen S1c vectors (`tests/unit/lib/crypto/labels.test.ts`). */
const VECTOR = {
  e: "AAECAwQFBgcICQoLDA0ODw",
  view: "dU8c6FLJjAckw6lc7hkqiMSwGvagZBOorFz5KcNRn3M",
  authEdit: "ftaeRUOF5CyO34zdkcfy_vFlZrOFzjOSG_ZOt36aqyE",
  authView: "3MbKzRSNgpl8zEGtBfoc7PewVb8e_ww1KmroinUE_AQ",
};

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

describe("share-keys (WebCrypto, seam S1)", () => {
  test("derives the frozen vectors", async () => {
    const e = bytes(VECTOR.e);
    expect(linkSecret(await viewFrom(e))).toBe(VECTOR.view);
    expect(await authEditFrom(e)).toBe(VECTOR.authEdit);
    expect(await authViewFrom(bytes(VECTOR.view))).toBe(VECTOR.authView);
  });

  test("keysFrom matches desktop main's Node derivation, hashes included", async () => {
    for (let round = 0; round < 8; round++) {
      const helper = makeShareSecrets();
      const e = new Uint8Array(helper.e);
      const owner = new Uint8Array(helper.owner);
      const web = await keysFrom(e, owner);
      const desktop = node.keysFrom(e, owner);
      expect(web.authEdit).toBe(desktop.authEdit);
      expect(web.authView).toBe(desktop.authView);
      expect(web.ownerToken).toBe(desktop.ownerToken);
      expect(web.hashes).toEqual(desktop.hashes);
      expect(web.hashes).toEqual(helper.hashes);
      expect(linkSecret(web.view)).toBe(linkSecret(desktop.view));
    }
  });

  test("fresh secrets come from getRandomValues, 16 bytes each, independent", async () => {
    const spy = spyOn(crypto, "getRandomValues");
    try {
      const a = await makeShareKeys();
      const b = await makeShareKeys();
      // Two calls per share: `e`, then the owner secret, never derived.
      expect(spy).toHaveBeenCalledTimes(4);
      expect(a.e.byteLength).toBe(SECRET_BYTES);
      expect(a.owner.byteLength).toBe(SECRET_BYTES);
      expect(sameSecret(a.e, b.e)).toBe(false);
      expect(sameSecret(a.owner, a.e)).toBe(false);
      expect(new Set(Object.values(a.hashes)).size).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });

  test("the hashes the server gets reveal no secret", async () => {
    const keys = await makeShareKeys();
    const sent = JSON.stringify(keys.hashes);
    for (const secret of [keys.e, keys.view, keys.owner]) {
      expect(sent).not.toContain(linkSecret(secret));
      expect(sent).not.toContain(Buffer.from(secret).toString("hex"));
    }
    expect(sent).not.toContain(keys.authEdit);
    expect(sent).not.toContain(keys.authView);
    expect(sent).not.toContain(keys.ownerToken);
  });

  test("refuses a secret of the wrong length", async () => {
    await expect(
      keysFrom(new Uint8Array(8), new Uint8Array(16)),
    ).rejects.toThrow();
  });

  test("sameSecret compares bytes and lengths", () => {
    const a = new Uint8Array([1, 2, 3]);
    expect(sameSecret(a, new Uint8Array([1, 2, 3]))).toBe(true);
    expect(sameSecret(a, new Uint8Array([1, 2, 4]))).toBe(false);
    expect(sameSecret(a, new Uint8Array([1, 2]))).toBe(false);
    expect(sameSecret(null, a)).toBe(false);
  });
});
