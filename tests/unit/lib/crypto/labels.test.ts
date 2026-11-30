import { describe, expect, it } from "bun:test";
import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  HKDF_HASH,
  HKDF_LABEL_PATTERN,
  HKDF_LABELS,
  HKDF_OUTPUT_BYTES,
  HKDF_SALT,
  RESERVED_HKDF_LABEL_PREFIXES,
  RETIRED_HKDF_LABELS,
} from "@/lib/crypto/labels";

/**
 * Every label ever registered. A label may leave {@link HKDF_LABELS} only
 * by moving to `RETIRED_HKDF_LABELS`; append here when one is added.
 */
const EVER_REGISTERED = [
  "tinydocy-view",
  "tinydocy/view/v1",
  "tinydocy/auth/edit/v1",
  "tinydocy/auth/view/v1",
];

const ACTIVE = Object.values(HKDF_LABELS) as string[];

function nodeDerive(input: Uint8Array, label: string): string {
  return Buffer.from(
    hkdfSync("sha256", input, HKDF_SALT, label, HKDF_OUTPUT_BYTES),
  ).toString("base64url");
}

async function webDerive(input: Uint8Array, label: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(input),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: HKDF_HASH,
      salt: new Uint8Array(HKDF_SALT),
      info: new TextEncoder().encode(label),
    },
    key,
    HKDF_OUTPUT_BYTES * 8,
  );
  return Buffer.from(bits).toString("base64url");
}

const bytes = (base64url: string) =>
  new Uint8Array(Buffer.from(base64url, "base64url"));

/**
 * Frozen outputs: a change here means every live link's tokens change.
 * `view` feeds `authView`, as in details §8.2.
 */
const VECTORS = [
  {
    e: "AAECAwQFBgcICQoLDA0ODw", // bytes 0x00…0x0f
    view: "dU8c6FLJjAckw6lc7hkqiMSwGvagZBOorFz5KcNRn3M",
    authEdit: "ftaeRUOF5CyO34zdkcfy_vFlZrOFzjOSG_ZOt36aqyE",
    authView: "3MbKzRSNgpl8zEGtBfoc7PewVb8e_ww1KmroinUE_AQ",
  },
  {
    e: "_____________________w", // 16 × 0xff
    view: "YGe1KbYcZoRoY7MmX5qFketETInqgqyX_C1O53gVR_8",
    authEdit: "wBOnvViJa1J9FlQIM8xLteMBNQhAf6sPq-GTUa2dBdE",
    authView: "dKRb9FxqQBJqRFcbwZp6TtuCm2SH5fCYAXCqZl-ozMc",
  },
];

describe("HKDF label registry (S1c)", () => {
  it("holds exactly the details §8.2 labels", () => {
    expect(HKDF_LABELS).toEqual({
      view: "tinydocy/view/v1",
      authEdit: "tinydocy/auth/edit/v1",
      authView: "tinydocy/auth/view/v1",
    });
  });

  it("has unique, well-formed, versioned labels", () => {
    expect(new Set(ACTIVE).size).toBe(ACTIVE.length);
    for (const label of ACTIVE) expect(label).toMatch(HKDF_LABEL_PATTERN);
  });

  it("never reuses a label: retired ones stay out, removed ones are retired", () => {
    for (const label of RETIRED_HKDF_LABELS)
      expect(ACTIVE).not.toContain(label);
    for (const label of EVER_REGISTERED) {
      expect(
        ACTIVE.includes(label) || RETIRED_HKDF_LABELS.includes(label),
      ).toBe(true);
    }
    for (const label of ACTIVE) expect(EVER_REGISTERED).toContain(label);
  });

  it("keeps the reserved prefixes free", () => {
    for (const prefix of RESERVED_HKDF_LABEL_PREFIXES) {
      for (const label of ACTIVE) expect(label.startsWith(prefix)).toBe(false);
    }
  });

  it("no label is a prefix of another (no ambiguous info strings)", () => {
    for (const a of ACTIVE) {
      for (const b of ACTIVE)
        if (a !== b) expect(b.startsWith(`${a}/`)).toBe(false);
    }
  });
});

describe("HKDF test vectors (Node hkdfSync and WebCrypto deriveBits agree)", () => {
  it("both match RFC 5869 A.3 (SHA-256, empty salt and info)", async () => {
    const ikm = new Uint8Array(22).fill(0x0b);
    const expected =
      "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8";
    const node = Buffer.from(hkdfSync("sha256", ikm, HKDF_SALT, "", 42));
    const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
      "deriveBits",
    ]);
    const web = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: HKDF_HASH,
        salt: new Uint8Array(0),
        info: new Uint8Array(0),
      },
      key,
      42 * 8,
    );
    expect(node.toString("hex")).toBe(expected);
    expect(Buffer.from(web).toString("hex")).toBe(expected);
  });

  for (const vector of VECTORS) {
    it(`derives the frozen tokens from e=${vector.e}`, async () => {
      const e = bytes(vector.e);
      for (const derive of [nodeDerive, webDerive]) {
        const view = await derive(e, HKDF_LABELS.view);
        expect(view).toBe(vector.view);
        expect(await derive(e, HKDF_LABELS.authEdit)).toBe(vector.authEdit);
        expect(await derive(bytes(view), HKDF_LABELS.authView)).toBe(
          vector.authView,
        );
      }
    });
  }

  it("agrees on random secrets for every label", async () => {
    for (let run = 0; run < 50; run++) {
      const input = crypto.getRandomValues(new Uint8Array(16 + (run % 17)));
      for (const label of ACTIVE) {
        expect(await webDerive(input, label)).toBe(nodeDerive(input, label));
      }
    }
  });
});

describe("seam audit (S1c): labels are never written inline", () => {
  const LABEL_LITERAL = /tinydocy(\/[a-z][a-z0-9-]*)+\/v[0-9]+|tinydocy-view/;
  const ALLOWED = new Set([
    "lib/crypto/labels.ts",
    "tests/unit/lib/crypto/labels.test.ts",
  ]);

  it("finds no label outside the registry in app, server or test code", () => {
    const glob = new Bun.Glob(
      "{app,components,desktop,extensions,hooks,lib,scripts,tests}/**/*.{ts,tsx,js,mjs,cjs}",
    );
    const offenders = [...glob.scanSync(".")]
      .filter((path) => !ALLOWED.has(path))
      .filter((path) => LABEL_LITERAL.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });
});
