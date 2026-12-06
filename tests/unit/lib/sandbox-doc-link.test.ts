import { describe, expect, it } from "bun:test";

import { parseSandboxDocLink, readLandingLink } from "@/lib/sandbox-doc-link";

const ORIGIN = "https://sandbox.example";
const UUID = "0b6f2d4e-1c3a-4f5b-9d7e-8a1b2c3d4e5f";

describe("parseSandboxDocLink", () => {
  it("reads a document and a heading", () => {
    expect(
      parseSandboxDocLink(`${ORIGIN}/?doc=${UUID}#launch-goals`, ORIGIN),
    ).toEqual({ docId: UUID, headingId: "launch-goals" });
  });

  it("reads a document without a heading", () => {
    expect(parseSandboxDocLink(`${ORIGIN}/?doc=team-notes`, ORIGIN)).toEqual({
      docId: "team-notes",
      headingId: null,
    });
  });

  it("takes the Playground by its id", () => {
    expect(parseSandboxDocLink(`${ORIGIN}/?doc=playground`, ORIGIN)).toEqual({
      docId: "playground",
      headingId: null,
    });
  });

  it("keeps other parameters out of the target", () => {
    expect(
      parseSandboxDocLink(`${ORIGIN}/?lang=en&doc=${UUID}&x=1#h1`, ORIGIN),
    ).toEqual({ docId: UUID, headingId: "h1" });
  });

  it("refuses another origin, scheme or port", () => {
    for (const href of [
      `https://evil.example/?doc=${UUID}`,
      `http://sandbox.example/?doc=${UUID}`,
      `https://sandbox.example:8443/?doc=${UUID}`,
      `https://sandbox.example.evil.example/?doc=${UUID}`,
    ]) {
      expect(parseSandboxDocLink(href, ORIGIN)).toBeNull();
    }
  });

  it("refuses another path", () => {
    for (const path of ["/library", "/s/abc", "/about", "//"]) {
      expect(
        parseSandboxDocLink(`${ORIGIN}${path}?doc=${UUID}`, ORIGIN),
      ).toBeNull();
    }
  });

  it("refuses a relative or malformed href", () => {
    for (const href of [
      `/?doc=${UUID}`,
      `?doc=${UUID}`,
      "not a url",
      "",
      `javascript:alert(1)//${ORIGIN}/?doc=${UUID}`,
    ]) {
      expect(parseSandboxDocLink(href, ORIGIN)).toBeNull();
    }
  });

  it("refuses a link without exactly one doc value", () => {
    expect(parseSandboxDocLink(`${ORIGIN}/`, ORIGIN)).toBeNull();
    expect(parseSandboxDocLink(`${ORIGIN}/?doc=`, ORIGIN)).toBeNull();
    expect(
      parseSandboxDocLink(`${ORIGIN}/?doc=${UUID}&doc=team-notes`, ORIGIN),
    ).toBeNull();
  });

  it("refuses ids the app's rules refuse", () => {
    for (const id of [
      "a".repeat(65),
      "global-tabs",
      "global-tabs-test",
      "../etc",
      "-leading-dash",
      "has space",
      "%3Cscript%3E",
      "a%00b",
      "%E2%80%AEevil",
    ]) {
      expect(parseSandboxDocLink(`${ORIGIN}/?doc=${id}`, ORIGIN)).toBeNull();
    }
  });

  it("accepts an id at the 64-character limit", () => {
    const id = `a${"b".repeat(63)}`;
    expect(parseSandboxDocLink(`${ORIGIN}/?doc=${id}`, ORIGIN)?.docId).toBe(id);
  });

  it("drops a heading id it doesn't accept but keeps the document", () => {
    for (const hash of [
      "#",
      "#has%20space",
      `#${"h".repeat(65)}`,
      "#<img src=x>",
      "#a/b",
    ]) {
      expect(
        parseSandboxDocLink(`${ORIGIN}/?doc=${UUID}${hash}`, ORIGIN),
      ).toEqual({ docId: UUID, headingId: null });
    }
  });
});

describe("parseSandboxDocLink: hostile URLs", () => {
  const SITE = "https://tiny.docs.plus";

  it("refuses userinfo, on either side of the host", () => {
    for (const href of [
      "https://evil@tiny.docs.plus/?doc=abc",
      "https://user:pass@tiny.docs.plus/?doc=abc",
      "https://:pass@tiny.docs.plus/?doc=abc",
      "https://tiny.docs.plus@evil.example/?doc=abc",
      "https://tiny.docs.plus\\@evil.example/?doc=abc",
    ]) {
      expect(parseSandboxDocLink(href, SITE)).toBeNull();
    }
  });

  it("refuses scheme-relative, backslash, data and look-alike hosts", () => {
    for (const href of [
      "//tiny.docs.plus/?doc=abc",
      "/\\evil.example/?doc=abc",
      "https://tiny.docs.plus./?doc=abc",
      "https://tiny.docs.plus/%2F?doc=abc",
      "data:text/html,https://tiny.docs.plus/?doc=abc",
      "https://xn--tny-docs-plus-xyz.example/?doc=abc",
      "https://tіny.docs.plus/?doc=abc", // Cyrillic і
    ]) {
      expect(parseSandboxDocLink(href, SITE)).toBeNull();
    }
  });

  it("accepts spellings that are the same origin", () => {
    for (const href of [
      "https://TINY.DOCS.PLUS:443/?doc=abc",
      "https:\\\\tiny.docs.plus\\?doc=abc",
    ]) {
      expect(parseSandboxDocLink(href, SITE)).toEqual({
        docId: "abc",
        headingId: null,
      });
    }
  });

  it("counts a percent-encoded doc parameter as a second value", () => {
    expect(parseSandboxDocLink(`${SITE}/?d%6Fc=a&doc=b`, SITE)).toBeNull();
    expect(readLandingLink(`${SITE}/?d%6Fc=a&doc=b&x=1`, SITE)).toEqual({
      target: null,
      cleanPath: "/?x=1",
    });
  });

  it("drops a percent-encoded heading id", () => {
    expect(parseSandboxDocLink(`${SITE}/?doc=abc#a%2Db`, SITE)).toEqual({
      docId: "abc",
      headingId: null,
    });
  });
});

describe("readLandingLink", () => {
  it("leaves a URL without doc alone", () => {
    expect(readLandingLink(`${ORIGIN}/`, ORIGIN)).toBeNull();
    expect(readLandingLink(`${ORIGIN}/?lang=en#top`, ORIGIN)).toBeNull();
    expect(readLandingLink(`${ORIGIN}/library?doc=${UUID}`, ORIGIN)).toBeNull();
  });

  it("returns the target and the URL without doc and the fragment", () => {
    expect(readLandingLink(`${ORIGIN}/?doc=${UUID}#h1`, ORIGIN)).toEqual({
      target: { docId: UUID, headingId: "h1" },
      cleanPath: "/",
    });
  });

  it("keeps the other parameters", () => {
    expect(
      readLandingLink(`${ORIGIN}/?lang=en-XA&doc=${UUID}&utm=x#h1`, ORIGIN)
        ?.cleanPath,
    ).toBe("/?lang=en-XA&utm=x");
  });

  it("strips a refused doc too", () => {
    expect(
      readLandingLink(`${ORIGIN}/?doc=${"x".repeat(200)}#h1`, ORIGIN),
    ).toEqual({ target: null, cleanPath: "/" });
    expect(readLandingLink(`${ORIGIN}/?doc=a&doc=b&lang=en`, ORIGIN)).toEqual({
      target: null,
      cleanPath: "/?lang=en",
    });
  });
});
