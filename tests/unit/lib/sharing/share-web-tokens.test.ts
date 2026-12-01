import { describe, expect, it } from "bun:test";

import {
  deriveJoinTokens,
  fromBase64url,
  toBase64url,
} from "@/lib/sharing/share-web-tokens";

/** The frozen S1c vectors (`tests/unit/lib/crypto/labels.test.ts`). */
const VECTORS = [
  {
    e: "AAECAwQFBgcICQoLDA0ODw",
    view: "dU8c6FLJjAckw6lc7hkqiMSwGvagZBOorFz5KcNRn3M",
    authEdit: "ftaeRUOF5CyO34zdkcfy_vFlZrOFzjOSG_ZOt36aqyE",
    authView: "3MbKzRSNgpl8zEGtBfoc7PewVb8e_ww1KmroinUE_AQ",
  },
  {
    e: "_____________________w",
    view: "YGe1KbYcZoRoY7MmX5qFketETInqgqyX_C1O53gVR_8",
    authEdit: "wBOnvViJa1J9FlQIM8xLteMBNQhAf6sPq-GTUa2dBdE",
    authView: "dKRb9FxqQBJqRFcbwZp6TtuCm2SH5fCYAXCqZl-ozMc",
  },
];

describe("deriveJoinTokens (S1, WebCrypto)", () => {
  for (const vector of VECTORS) {
    it(`an edit link e=${vector.e} gives auth_edit, and auth_view for the fallback`, async () => {
      expect(await deriveJoinTokens("edit", vector.e)).toEqual({
        role: "edit",
        token: vector.authEdit,
        viewToken: vector.authView,
      });
    });

    it(`a view link v=${vector.view.slice(0, 8)}… gives only auth_view`, async () => {
      expect(await deriveJoinTokens("view", vector.view)).toEqual({
        role: "view",
        token: vector.authView,
        viewToken: vector.authView,
      });
    });
  }

  it("refuses a malformed secret", async () => {
    await expect(deriveJoinTokens("edit", "short")).rejects.toThrow();
    await expect(deriveJoinTokens("view", VECTORS[0].e)).rejects.toThrow();
  });
});

describe("base64url", () => {
  it("round-trips every length and matches Node", () => {
    for (let length = 0; length < 40; length++) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 37 + 11) & 255);
      const text = toBase64url(bytes);
      expect(text).toBe(Buffer.from(bytes).toString("base64url"));
      expect(fromBase64url(text)).toEqual(bytes);
    }
  });

  it("refuses characters outside the alphabet", () => {
    expect(() => fromBase64url("ab+c")).toThrow();
  });
});
