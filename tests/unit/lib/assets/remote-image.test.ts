/**
 * The remote image path and fetch rule shared by the desktop renderer and
 * main (OF2 follow-up): the path round-trips any src up to the cap, and
 * main fetches only `http(s)` URLs on a public host.
 */
import { describe, expect, test } from "bun:test";

import {
  isFetchableImageSrc,
  isRemoteImagePath,
  MAX_REMOTE_IMAGE_SRC,
  parseRemoteImagePath,
  remoteImagePath,
} from "@/lib/assets/remote-image";

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("remoteImagePath", () => {
  test("round-trips srcs, Unicode and the longest one included", () => {
    for (const src of [
      "https://example.com/a.png",
      "https://example.com/a b?c=d&e=f#g",
      "https://例え.テスト/画像.png?q=🙂",
      `https://example.com/${"x".repeat(MAX_REMOTE_IMAGE_SRC - 20)}`,
      `https://example.com/${"é".repeat(2000)}`,
    ]) {
      const path = remoteImagePath(DOC, src);
      expect(path).toMatch(/^\/_remote\/[0-9a-f-]{36}\/[A-Za-z0-9_-]+$/);
      expect(isRemoteImagePath(path)).toBe(true);
      expect(parseRemoteImagePath(path)).toEqual({ docId: DOC, src });
    }
  });

  test("refuses malformed paths", () => {
    const good = remoteImagePath(DOC, "https://example.com/a.png");
    const encoded = good.split("/").pop() as string;
    for (const bad of [
      "/_remote",
      "/_remote/",
      `/_remote/${DOC}`,
      `/_remote/${DOC.toUpperCase()}/${encoded}`,
      `/_remote/${DOC}/${encoded}/x`,
      `/_remote/${DOC}/${encoded}=`,
      `/_remote/${DOC}/%41`,
      `/_asset/${DOC}/${encoded}`,
      // Not UTF-8.
      `/_remote/${DOC}/_w`,
      remoteImagePath(DOC, "x".repeat(MAX_REMOTE_IMAGE_SRC + 1)),
    ])
      expect(parseRemoteImagePath(bad)).toBeNull();
    expect(isRemoteImagePath("/_remoteX")).toBe(false);
  });
});

describe("isFetchableImageSrc", () => {
  test("http(s) on a public host", () => {
    for (const src of [
      "https://example.com/a.png",
      "http://example.com:8080/a.png",
      "https://8.8.8.8/a.png",
      "https://[2001:db8::1]/a.png",
      "https://172.32.0.1/a.png",
    ])
      expect(isFetchableImageSrc(src)).toBe(true);
  });

  test("never loopback, private, link-local, credentials or other schemes", () => {
    for (const src of [
      "http://localhost/a.png",
      "http://app.localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://127.1/a.png",
      "http://2130706433/a.png",
      "http://0x7f000001/a.png",
      "http://0.0.0.0/a.png",
      "http://10.1.2.3/a.png",
      "http://172.16.0.1/a.png",
      "http://192.168.0.1/a.png",
      "http://100.64.0.1/a.png",
      "http://169.254.169.254/latest",
      "http://224.0.0.1/a.png",
      "http://[::1]/a.png",
      "http://[::]/a.png",
      "http://[::ffff:127.0.0.1]/a.png",
      "http://[fd00::1]/a.png",
      "http://[fe80::1]/a.png",
      "https://user:pass@example.com/a.png",
      "ftp://example.com/a.png",
      "file:///etc/passwd",
      "data:image/png;base64,AA==",
      "blob:app://tinydocy/x",
      "asset:sha256-00",
      "app://tinydocy/_asset/00",
      "not a url",
      `https://example.com/${"x".repeat(MAX_REMOTE_IMAGE_SRC)}`,
    ])
      expect(isFetchableImageSrc(src)).toBe(false);
  });

  test("loopback only with the test hook", () => {
    expect(
      isFetchableImageSrc("http://127.0.0.1:4599/a.png", {
        allowLoopback: true,
      }),
    ).toBe(true);
    expect(
      isFetchableImageSrc("http://10.0.0.1/a.png", { allowLoopback: true }),
    ).toBe(false);
  });
});
