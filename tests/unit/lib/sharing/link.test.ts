import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";

import {
  formatLinkFragment,
  isLinkSecret,
  LINK_PROBLEM_COPY,
  LINK_SECRET_LENGTH,
  type LinkFragment,
  type LinkRole,
  MAX_FRAGMENT_LENGTH,
  parseLinkFragment,
  RESERVED_FRAGMENT_KEYS,
} from "@/lib/sharing/link";
import { decodeBase64url } from "@/lib/sharing/share-token";
import {
  pickOne,
  type Rng,
  randInt,
  seededRng,
} from "@/tests/helpers/comment-fuzz-ops";

const BYTES: Record<LinkRole, number> = { edit: 16, view: 32 };
const ROLES = ["edit", "view"] as const;
const KEY: Record<LinkRole, string> = { edit: "e", view: "v" };

/** Runs per property; a failure names its seed. */
const RUNS = 500;
const BASE_SEED = Number(process.env.LINK_PROPERTY_SEED ?? 1);

function secret(role: LinkRole): string {
  return randomBytes(BYTES[role]).toString("base64url");
}

function property(name: string, body: (rng: Rng) => void): void {
  it(`${name} (${RUNS} seeded runs)`, () => {
    for (let run = 0; run < RUNS; run++) {
      const seed = (BASE_SEED + run) >>> 0;
      try {
        body(seededRng(seed));
      } catch (error) {
        throw new Error(`failed with LINK_PROPERTY_SEED=${seed}: ${error}`);
      }
    }
  });
}

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function randomFrom(rng: Rng, alphabet: string, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++)
    out += alphabet[randInt(rng, 0, alphabet.length - 1)];
  return out;
}

/** Bytes from the seed, so a failing run replays. */
function seededSecret(rng: Rng, role: LinkRole): string {
  const bytes = new Uint8Array(BYTES[role]);
  for (let i = 0; i < bytes.length; i++) bytes[i] = randInt(rng, 0, 255);
  return Buffer.from(bytes).toString("base64url");
}

function unknownPair(rng: Rng): string {
  const key = pickOne(rng, [
    "a",
    "lang",
    "ref",
    "t",
    "v2",
    "utm_source",
    "q.x",
  ]);
  const value = Array.from({ length: randInt(rng, 0, 8) }, () =>
    pickOne(rng, [
      randomFrom(rng, BASE64URL, randInt(rng, 1, 6)),
      // Encoded `&`, `=`, `e`, `k`, a broken escape, a raw `=` or `#`.
      "%26",
      "%3D",
      "%65",
      "%6B",
      "%",
      "%Z",
      "=",
      "#",
    ]),
  ).join("");
  return `${key}=${value}`;
}

function safeDecode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

function shuffle<T>(rng: Rng, items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randInt(rng, 0, i);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe("link fragment grammar (S1b)", () => {
  it("reads edit and view links, with or without the #", () => {
    const e = secret("edit");
    const v = secret("view");
    expect(parseLinkFragment(`#e=${e}`)).toEqual({ kind: "edit", secret: e });
    expect(parseLinkFragment(`e=${e}`)).toEqual({ kind: "edit", secret: e });
    expect(parseLinkFragment(`#v=${v}`)).toEqual({ kind: "view", secret: v });
    expect(parseLinkFragment(`  #v=${v}\n`)).toEqual({
      kind: "view",
      secret: v,
    });
  });

  it("is missing without a fragment, and never throws on non-strings", () => {
    for (const input of ["", "#", "   ", undefined, null, 42, {}]) {
      expect(parseLinkFragment(input)).toEqual({ kind: "missing" });
    }
  });

  it("says newer, never not found, for a link with only unknown keys", () => {
    expect(parseLinkFragment("#p=abc")).toEqual({ kind: "newer" });
    expect(parseLinkFragment("#E=abc&V=def")).toEqual({ kind: "newer" });
    expect(parseLinkFragment("#future=1&other=")).toEqual({ kind: "newer" });
    expect(LINK_PROBLEM_COPY.newer).toBe("Update TinyDocy to open this link.");
    expect(LINK_PROBLEM_COPY.newer).not.toMatch(/not found|doesn't exist/i);
  });

  it("refuses reserved keys even beside a valid secret", () => {
    const e = secret("edit");
    for (const key of RESERVED_FRAGMENT_KEYS) {
      expect(parseLinkFragment(`#${key}=anything`)).toEqual({ kind: "newer" });
      expect(parseLinkFragment(`#e=${e}&${key}=1`)).toEqual({ kind: "newer" });
      expect(parseLinkFragment(`#${key}=&v=${secret("view")}`)).toEqual({
        kind: "newer",
      });
    }
    expect(RESERVED_FRAGMENT_KEYS).toEqual(["k", "s", "x"]);
  });

  it("ignores unknown keys beside a secret", () => {
    const e = secret("edit");
    expect(parseLinkFragment(`#lang=fr&e=${e}&utm=x`)).toEqual({
      kind: "edit",
      secret: e,
    });
  });

  it("prefers the edit secret when both are present", () => {
    const e = secret("edit");
    const v = secret("view");
    expect(parseLinkFragment(`#v=${v}&e=${e}`)).toEqual({
      kind: "edit",
      secret: e,
    });
  });

  it("is incomplete for truncated, mangled or ambiguous links", () => {
    const e = secret("edit");
    const v = secret("view");
    for (const fragment of [
      "#e",
      "#e=",
      `#e=${e.slice(0, -1)}`,
      `#e=${e}A`,
      `#e=${e}==`,
      `#v=${v.slice(0, 30)}`,
      `#e=${e}&e=${e}`,
      `#e=${e}&e=${secret("edit")}`,
      `#e=${e.slice(0, -1)}&v=${v}`,
      `#e=${e.replace(/^./, "+")}`,
      "#&",
      "#&&&",
      "#%E0%A4%A",
      `#e=${e}%`,
    ]) {
      expect(parseLinkFragment(fragment)).toEqual({ kind: "incomplete" });
    }
  });

  it("refuses non-canonical base64url (stray bits in the last character)", () => {
    // 16 bytes end in A, Q, g or w; 32 bytes in a multiple-of-4 character.
    const e = `${"A".repeat(21)}B`;
    const v = `${"A".repeat(42)}B`;
    expect(parseLinkFragment(`#e=${e}`)).toEqual({ kind: "incomplete" });
    expect(parseLinkFragment(`#v=${v}`)).toEqual({ kind: "incomplete" });
  });

  it("decodes each pair on its own: an unknown pair never affects the others", () => {
    const e = secret("edit");
    const edit: LinkFragment = { kind: "edit", secret: e };
    // A broken `%` in an unknown value is ignored with the pair.
    expect(parseLinkFragment(`#e=${e}&y=100%`)).toEqual(edit);
    // Encoded separators inside an unknown value add no pair.
    expect(parseLinkFragment(`#e=${e}&y=a%26k%3D1`)).toEqual(edit);
    expect(parseLinkFragment(`#junk=x%26e%3D${e}`)).toEqual({ kind: "newer" });
    // Malformed unknown parts are unknown pairs too.
    expect(parseLinkFragment(`#e=${e}&junk`)).toEqual(edit);
    expect(parseLinkFragment(`#=value&e=${e}`)).toEqual(edit);
    expect(parseLinkFragment(`#%ZZ=1&e=${e}`)).toEqual(edit);
    expect(parseLinkFragment("#junk")).toEqual({ kind: "newer" });
    // An encoded key or secret is still read.
    expect(parseLinkFragment(`#%65=${e}`)).toEqual(edit);
    expect(
      parseLinkFragment(`#e=%${e.charCodeAt(0).toString(16)}${e.slice(1)}`),
    ).toEqual(edit);
    expect(parseLinkFragment(`#%6B=1&e=${e}`)).toEqual({ kind: "newer" });
  });

  it("decodes the whole fragment first only when it has no raw =", () => {
    const e = secret("edit");
    expect(parseLinkFragment(`#e%3D${e}`)).toEqual({ kind: "edit", secret: e });
    expect(parseLinkFragment(`#e%3D${e}%26lang%3Dfr`)).toEqual({
      kind: "edit",
      secret: e,
    });
    expect(parseLinkFragment(`#k%3D1%26e%3D${e}`)).toEqual({ kind: "newer" });
    expect(parseLinkFragment("#%E0%A4%A")).toEqual({ kind: "incomplete" });
  });

  it("tolerates stray ampersands", () => {
    const e = secret("edit");
    expect(parseLinkFragment(`#&e=${e}&&`)).toEqual({
      kind: "edit",
      secret: e,
    });
  });

  it("refuses an over-long fragment unread", () => {
    const e = secret("edit");
    const long = `#e=${e}&pad=${"a".repeat(MAX_FRAGMENT_LENGTH)}`;
    expect(parseLinkFragment(long)).toEqual({ kind: "incomplete" });
    const parts = Array.from({ length: 20 }, (_, i) => `p${i}=1`).join("&");
    expect(parseLinkFragment(`#e=${e}&${parts}`)).toEqual({
      kind: "incomplete",
    });
  });

  it("formats only well-formed secrets", () => {
    const e = secret("edit");
    expect(formatLinkFragment("edit", e)).toBe(`e=${e}`);
    expect(() => formatLinkFragment("edit", secret("view"))).toThrow();
    expect(() => formatLinkFragment("view", e)).toThrow();
    expect(() => formatLinkFragment("view", "")).toThrow();
  });

  it("knows each secret's length", () => {
    expect(secret("edit")).toHaveLength(LINK_SECRET_LENGTH.edit);
    expect(secret("view")).toHaveLength(LINK_SECRET_LENGTH.view);
  });
});

describe("link fragment grammar (properties)", () => {
  property("format then parse round-trips every secret", (rng) => {
    for (const role of ROLES) {
      const value = seededSecret(rng, role);
      expect(parseLinkFragment(`#${formatLinkFragment(role, value)}`)).toEqual({
        kind: role,
        secret: value,
      } as LinkFragment);
    }
  });

  property("agrees with the server's base64url decoder", (rng) => {
    for (const role of ROLES) {
      const text = randomFrom(rng, BASE64URL, LINK_SECRET_LENGTH[role]);
      expect(isLinkSecret(role, text)).toBe(
        decodeBase64url(text, BYTES[role]) !== null,
      );
    }
  });

  property("unknown keys in any order never change the result", (rng) => {
    const role = pickOne(rng, ROLES);
    const value = seededSecret(rng, role);
    const extras = Array.from({ length: randInt(rng, 0, 5) }, () =>
      unknownPair(rng),
    );
    const fragment = shuffle(rng, [`${KEY[role]}=${value}`, ...extras]).join(
      "&",
    );
    expect(parseLinkFragment(fragment)).toEqual({
      kind: role,
      secret: value,
    } as LinkFragment);
  });

  property("a reserved key anywhere makes the link newer", (rng) => {
    const role = pickOne(rng, ROLES);
    const parts = [
      `${KEY[role]}=${seededSecret(rng, role)}`,
      `${pickOne(rng, RESERVED_FRAGMENT_KEYS)}=${randomFrom(rng, BASE64URL, randInt(rng, 0, 43))}`,
      ...Array.from({ length: randInt(rng, 0, 3) }, () => unknownPair(rng)),
    ];
    expect(parseLinkFragment(shuffle(rng, parts).join("&"))).toEqual({
      kind: "newer",
    });
  });

  property("a truncated link never opens", (rng) => {
    const role = pickOne(rng, ROLES);
    const full = `${KEY[role]}=${seededSecret(rng, role)}`;
    const cut = full.slice(0, randInt(rng, 0, full.length - 1));
    expect(["incomplete", "missing"]).toContain(
      parseLinkFragment(`#${cut}`).kind,
    );
  });

  property("one changed character never yields another secret", (rng) => {
    const role = pickOne(rng, ROLES);
    const value = seededSecret(rng, role);
    const full = `${KEY[role]}=${value}`;
    const at = randInt(rng, 2, full.length - 1);
    const mutated =
      full.slice(0, at) +
      randomFrom(rng, `${BASE64URL}=&%+/ `, 1) +
      full.slice(at + 1);
    const result = parseLinkFragment(mutated);
    if (result.kind === "edit" || result.kind === "view") {
      // Only a same-shape secret can come back, and it is the text as given.
      expect(mutated).toBe(`${KEY[role]}=${result.secret}`);
    }
  });

  property(
    "random fragments never throw and only open a well-formed secret",
    (rng) => {
      const alphabet = `${BASE64URL}evksx=&%#.~+/ é\u{1F600}`;
      const fragment = randomFrom(rng, alphabet, randInt(rng, 0, 120));
      const result = parseLinkFragment(fragment);
      expect(["edit", "view", "newer", "incomplete", "missing"]).toContain(
        result.kind,
      );
      if (result.kind === "edit" || result.kind === "view") {
        expect(isLinkSecret(result.kind, result.secret)).toBe(true);
        // It came from one `e=` or `v=` pair, decoded on its own (or from
        // the whole fragment, when that had no raw `=`).
        const body = fragment.trim().replace(/^#/, "");
        const pairs = [
          ...body.split("&"),
          ...(body.includes("=") ? [] : (safeDecode(body) ?? "").split("&")),
        ];
        const pair = `${KEY[result.kind]}=${result.secret}`;
        expect(pairs.some((part) => safeDecode(part) === pair)).toBe(true);
      }
    },
  );
});
