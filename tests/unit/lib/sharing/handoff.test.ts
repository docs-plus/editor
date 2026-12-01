import { describe, expect, it } from "bun:test";

import { parseShareDeepLink } from "@/lib/sharing/deep-link";
import {
  deepLinkFor,
  handoffActions,
  readHandoffLink,
  shareLinkFor,
  strippedUrl,
} from "@/lib/sharing/handoff";
import { hocusHttpOrigin } from "@/lib/sharing/hocus-http-origin";

const ID = "7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";
const E = "AAECAwQFBgcICQoLDA0ODw";

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("handoffActions (PT-D9)", () => {
  it("offers Open in app on desktops only", () => {
    for (const userAgent of [MAC, WINDOWS])
      expect(
        handoffActions({ userAgent, maxTouchPoints: 0, standalone: false }),
      ).toEqual({ openInApp: true, copyLink: false });
  });

  it("hides Open in app on iPhone and Android; Copy link only on iOS in Safari", () => {
    expect(
      handoffActions({
        userAgent: IPHONE,
        maxTouchPoints: 5,
        standalone: false,
      }),
    ).toEqual({ openInApp: false, copyLink: true });
    expect(
      handoffActions({
        userAgent: IPHONE,
        maxTouchPoints: 5,
        standalone: true,
      }),
    ).toEqual({ openInApp: false, copyLink: false });
    expect(
      handoffActions({
        userAgent: ANDROID,
        maxTouchPoints: 5,
        standalone: false,
      }),
    ).toEqual({ openInApp: false, copyLink: false });
  });

  it("treats iPadOS (a Mac user agent with touch) as iOS", () => {
    expect(
      handoffActions({ userAgent: MAC, maxTouchPoints: 5, standalone: false }),
    ).toEqual({ openInApp: false, copyLink: true });
  });
});

describe("readHandoffLink", () => {
  it("reads an edit or view link through the S1b grammar", () => {
    expect(readHandoffLink(ID, `#e=${E}`)).toEqual({
      kind: "join",
      shareId: ID,
      role: "edit",
      secret: E,
    });
  });

  it("passes the S1b problems through", () => {
    expect(readHandoffLink(ID, "")).toEqual({ kind: "missing" });
    expect(readHandoffLink(ID, "#e=abc")).toEqual({ kind: "incomplete" });
    expect(readHandoffLink(ID, `#k=1&e=${E}`)).toEqual({ kind: "newer" });
  });
});

describe("links the page writes", () => {
  const link = { kind: "join", shareId: ID, role: "edit", secret: E } as const;

  it("strips the fragment and keeps the path", () => {
    expect(strippedUrl(`https://tiny.docs.plus/s/${ID}#e=${E}`)).toBe(
      `/s/${ID}`,
    );
  });

  it("copies the link it was sent", () => {
    expect(shareLinkFor("https://tiny.docs.plus", link)).toBe(
      `https://tiny.docs.plus/s/${ID}#e=${E}`,
    );
  });

  it("writes a deep link desktop main accepts (S5b)", () => {
    const deep = deepLinkFor("tiny.docs.plus", link);
    expect(parseShareDeepLink(deep, { defaultHost: "tiny.docs.plus" })).toEqual(
      {
        kind: "join",
        server: "tiny.docs.plus",
        shareId: ID,
        role: "edit",
        secret: E,
      },
    );
  });
});

describe("hocusHttpOrigin", () => {
  it("maps the socket URL to the HTTP origin beside it", () => {
    expect(hocusHttpOrigin("wss://ws.tiny.docs.plus")).toBe(
      "https://ws.tiny.docs.plus",
    );
    expect(hocusHttpOrigin("ws://127.0.0.1:4511/?schema=3")).toBe(
      "http://127.0.0.1:4511",
    );
  });

  it("refuses anything else", () => {
    expect(hocusHttpOrigin("https://example.com")).toBeNull();
    expect(hocusHttpOrigin("not a url")).toBeNull();
  });
});
