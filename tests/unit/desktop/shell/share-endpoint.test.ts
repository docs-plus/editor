/**
 * #333 review: sharing talks to one server/link-host pair. A link for
 * `tiny.docs.plus` never sends its token to another server, and plain
 * `ws:` is for test builds only.
 */
import { describe, expect, it } from "bun:test";

import {
  KNOWN_SHARE_ENDPOINTS,
  resolveShareEndpoint,
} from "@/desktop/main/share-endpoint";

const RELEASE = { testBuild: false } as const;

describe("resolveShareEndpoint", () => {
  it("a release build shares only through a known pair, over wss", () => {
    expect(resolveShareEndpoint("wss://ws.tiny.docs.plus", RELEASE)).toEqual(
      KNOWN_SHARE_ENDPOINTS[0],
    );
    expect(resolveShareEndpoint("wss://ws.tiny.docs.plus/", RELEASE)).toEqual(
      KNOWN_SHARE_ENDPOINTS[0],
    );
    // Another server: its tokens would be for links naming tiny.docs.plus.
    expect(resolveShareEndpoint("wss://sync.example.com", RELEASE)).toBeNull();
    // A release build never pairs on its own, even when asked to.
    expect(
      resolveShareEndpoint("wss://sync.example.com", {
        testBuild: false,
        testLinkHost: "example.com",
      }),
    ).toBeNull();
  });

  it("plain ws (the default local server) is off outside test builds", () => {
    expect(resolveShareEndpoint("ws://127.0.0.1:1234", RELEASE)).toBeNull();
    expect(resolveShareEndpoint("ws://ws.tiny.docs.plus", RELEASE)).toBeNull();
  });

  it("a test build pairs a local server only with an explicit link host", () => {
    expect(
      resolveShareEndpoint("ws://127.0.0.1:4581", { testBuild: true }),
    ).toBeNull();
    expect(
      resolveShareEndpoint("ws://127.0.0.1:4581", {
        testBuild: true,
        testLinkHost: "tiny.docs.plus",
      }),
    ).toEqual({ server: "ws://127.0.0.1:4581", linkHost: "tiny.docs.plus" });
    expect(
      resolveShareEndpoint("ws://127.0.0.1:4581", {
        testBuild: true,
        testLinkHost: "not a host/",
      }),
    ).toBeNull();
  });

  it("anything that isn't a bare ws(s) origin is refused", () => {
    for (const url of [
      "",
      "https://ws.tiny.docs.plus",
      "wss://user:pw@ws.tiny.docs.plus",
      "wss://ws.tiny.docs.plus/path",
      "wss://ws.tiny.docs.plus/?q=1",
      "not a url",
    ])
      expect(
        resolveShareEndpoint(url, { testBuild: true, testLinkHost: "x.test" }),
      ).toBeNull();
  });
});
