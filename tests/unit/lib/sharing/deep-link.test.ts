import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";

import { DEEP_LINK_SCHEME } from "@/desktop/shared/app-identity";
import {
  formatShareDeepLink,
  MAX_SHARE_DEEP_LINK_LENGTH,
  normalizeShareHost,
  OTHER_SERVER_COPY,
  parseShareDeepLink,
  SHARE_DEEP_LINK_SCHEME,
} from "@/lib/sharing/deep-link";
import type { LinkRole } from "@/lib/sharing/link";
import { mintShareId } from "@/lib/sharing/share-name";
import {
  pickOne,
  type Rng,
  randInt,
  seededRng,
} from "@/tests/helpers/comment-fuzz-ops";

const HOST = "tiny.docs.plus";
const options = { defaultHost: HOST };
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
const e = randomBytes(16).toString("base64url");
const v = randomBytes(32).toString("base64url");

const RUNS = 500;
const BASE_SEED = Number(process.env.DEEP_LINK_PROPERTY_SEED ?? 1);

function property(name: string, body: (rng: Rng) => void): void {
  it(`${name} (${RUNS} seeded runs)`, () => {
    for (let run = 0; run < RUNS; run++) {
      const seed = (BASE_SEED + run) >>> 0;
      try {
        body(seededRng(seed));
      } catch (error) {
        throw new Error(
          `failed with DEEP_LINK_PROPERTY_SEED=${seed}: ${error}`,
        );
      }
    }
  });
}

function seededSecret(rng: Rng, role: LinkRole): string {
  const bytes = new Uint8Array(role === "edit" ? 16 : 32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = randInt(rng, 0, 255);
  return Buffer.from(bytes).toString("base64url");
}

function seededShareId(rng: Rng): string {
  const hex = () => randInt(rng, 0, 15).toString(16);
  const run = (n: number) => Array.from({ length: n }, hex).join("");
  return `${run(8)}-${run(4)}-4${run(3)}-${pickOne(rng, ["8", "9", "a", "b"])}${run(3)}-${run(12)}`;
}

describe("share deep link (S5b)", () => {
  it("uses the app's own scheme", () => {
    expect(SHARE_DEEP_LINK_SCHEME).toBe(DEEP_LINK_SCHEME);
  });

  it("joins a link to the default server, keeping the server", () => {
    expect(
      parseShareDeepLink(
        `tinydocy://open?server=${HOST}&id=${id}#e=${e}`,
        options,
      ),
    ).toEqual({
      kind: "join",
      server: HOST,
      shareId: id,
      role: "edit",
      secret: e,
    });
    expect(
      parseShareDeepLink(
        `TinyDocy://open/?id=${id.toUpperCase()}&server=Tiny.Docs.Plus#v=${v}`,
        options,
      ),
    ).toEqual({
      kind: "join",
      server: HOST,
      shareId: id,
      role: "view",
      secret: v,
    });
  });

  it("refuses every other server, whatever the fragment says", () => {
    for (const server of [
      "docs.example.com",
      "tiny.docs.plus:8443",
      "evil.tiny.docs.plus",
      "tiny.docs.plus.evil.com",
      "localhost:4291",
      "127.0.0.1",
      "[::1]:8443",
    ]) {
      for (const fragment of [`#e=${e}`, "#k=private", "", "#e="]) {
        expect(
          parseShareDeepLink(
            `tinydocy://open?server=${server}&id=${id}${fragment}`,
            options,
          ),
        ).toEqual({
          kind: "other_server",
          server: normalizeShareHost(server) as string,
        });
      }
    }
    expect(OTHER_SERVER_COPY).toBe(
      "TinyDocy can't open links from other servers yet.",
    );
  });

  it("says newer or incomplete for the default server's odd fragments", () => {
    const base = `tinydocy://open?server=${HOST}&id=${id}`;
    expect(parseShareDeepLink(`${base}#k=abc`, options)).toEqual({
      kind: "newer",
      server: HOST,
      shareId: id,
    });
    expect(parseShareDeepLink(`${base}#e=${e}&s=other`, options)?.kind).toBe(
      "newer",
    );
    for (const link of [
      base,
      `${base}#`,
      `${base}#e=${e.slice(1)}`,
      `${base}#e=${e}&e=${e}`,
    ]) {
      expect(parseShareDeepLink(link, options)).toEqual({
        kind: "incomplete",
        server: HOST,
        shareId: id,
      });
    }
  });

  it("ignores unknown query keys but refuses a repeated server or id", () => {
    expect(
      parseShareDeepLink(
        `tinydocy://open?v=2&server=${HOST}&id=${id}&ref=web#e=${e}`,
        options,
      )?.kind,
    ).toBe("join");
    for (const query of [
      `server=${HOST}&server=${HOST}&id=${id}`,
      `server=${HOST}&server=evil.com&id=${id}`,
      `server=${HOST}&id=${id}&id=${mintShareId()}`,
    ]) {
      expect(
        parseShareDeepLink(`tinydocy://open?${query}#e=${e}`, options),
      ).toBeNull();
    }
  });

  it("refuses links that aren't this grammar", () => {
    for (const link of [
      `tinydocy://open#e=${e}`,
      `tinydocy://open?id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}#e=${e}`,
      `tinydocy://open?server=&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}&id=not-a-uuid#e=${e}`,
      `tinydocy://open?server=${HOST}&id=00000000-0000-1000-8000-000000000000#e=${e}`,
      `tinydocy://open/s?server=${HOST}&id=${id}#e=${e}`,
      `tinydocy://opener?server=${HOST}&id=${id}#e=${e}`,
      `tinydocy:open?server=${HOST}&id=${id}#e=${e}`,
      `https://open?server=${HOST}&id=${id}#e=${e}`,
      `tinydocy://local/${id}`,
      `tinydocy://open?server=https://${HOST}&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}/s&id=${id}#e=${e}`,
      `tinydocy://open?server=user@${HOST}&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}%2F..&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}:443&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}:99999&id=${id}#e=${e}`,
      `tinydocy://open?server=${HOST}&id=${id}\0#e=${e}`,
      `tinydocy://open?server=${HOST}&id=${id}#e=${e}${"a".repeat(MAX_SHARE_DEEP_LINK_LENGTH)}`,
      "",
      42,
      null,
    ]) {
      expect(parseShareDeepLink(link, options)).toBeNull();
    }
  });

  it("formats the link the handoff page opens", () => {
    expect(
      formatShareDeepLink({
        server: HOST,
        shareId: id,
        role: "edit",
        secret: e,
      }),
    ).toBe(`tinydocy://open?server=${HOST}&id=${id}#e=${e}`);
    expect(() =>
      formatShareDeepLink({
        server: "https://x",
        shareId: id,
        role: "edit",
        secret: e,
      }),
    ).toThrow();
    expect(() =>
      formatShareDeepLink({
        server: HOST,
        shareId: "nope",
        role: "edit",
        secret: e,
      }),
    ).toThrow();
    expect(() =>
      formatShareDeepLink({
        server: HOST,
        shareId: id,
        role: "view",
        secret: e,
      }),
    ).toThrow();
  });
});

describe("share deep link (properties)", () => {
  const hosts = [
    HOST,
    "docs.example.com",
    "self.host:8443",
    "10.0.0.2",
    "localhost",
  ];

  property("format then parse keeps server, id, role and secret", (rng) => {
    const role = pickOne(rng, ["edit", "view"] as const);
    const link = {
      server: pickOne(rng, hosts),
      shareId: seededShareId(rng),
      role,
      secret: seededSecret(rng, role),
    };
    const parsed = parseShareDeepLink(formatShareDeepLink(link), options);
    expect(parsed).toEqual(
      link.server === HOST
        ? { kind: "join", ...link }
        : { kind: "other_server", server: link.server },
    );
  });

  property("only the default host ever joins", (rng) => {
    const parts = [
      "tinydocy://open?",
      "server=",
      HOST,
      "evil.com",
      ".",
      ":",
      "@",
      "&",
      "id=",
      id,
      "#e=",
      e,
      "#v=",
      v,
      "%",
      "/",
      "?",
    ];
    const link = Array.from({ length: randInt(rng, 1, 10) }, () =>
      pickOne(rng, parts),
    ).join("");
    const parsed = parseShareDeepLink(link, options);
    if (parsed?.kind === "join") {
      expect(parsed.server).toBe(HOST);
      expect(parsed.shareId).toBe(id);
      expect([e, v]).toContain(parsed.secret);
    }
    if (parsed?.kind === "other_server") expect(parsed.server).not.toBe(HOST);
  });
});
