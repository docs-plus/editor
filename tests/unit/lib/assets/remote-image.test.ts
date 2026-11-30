/**
 * The remote image path shared by the desktop renderer and main (OF2
 * follow-up): it carries main's token and round-trips any src up to the
 * cap. Where main may fetch from is tested in `remote-image-net.test.ts`.
 */
import { describe, expect, test } from "bun:test";

import {
  isRemoteImagePath,
  isRemoteImageToken,
  MAX_REMOTE_IMAGE_SRC,
  parseRemoteImagePath,
  remoteImagePath,
} from "@/lib/assets/remote-image";

const TOKEN = "0123456789abcdef0123456789abcdef";

describe("remoteImagePath", () => {
  test("round-trips srcs, Unicode and the longest one included", () => {
    for (const src of [
      "https://example.com/a.png",
      "https://example.com/a b?c=d&e=f#g",
      "https://例え.テスト/画像.png?q=🙂",
      `https://example.com/${"x".repeat(MAX_REMOTE_IMAGE_SRC - 20)}`,
      `https://example.com/${"é".repeat(2000)}`,
      `https://example.com/${"🙂".repeat(2000)}`,
    ]) {
      const path = remoteImagePath(TOKEN, src);
      expect(path).toMatch(/^\/_remote\/[0-9a-f]{32}\/[A-Za-z0-9_-]+$/);
      expect(isRemoteImagePath(path)).toBe(true);
      expect(parseRemoteImagePath(path)).toEqual({ token: TOKEN, src });
    }
  });

  test("refuses malformed paths", () => {
    const good = remoteImagePath(TOKEN, "https://example.com/a.png");
    const encoded = good.split("/").pop() as string;
    for (const bad of [
      "/_remote",
      "/_remote/",
      `/_remote/${TOKEN}`,
      `/_remote/${TOKEN.toUpperCase()}/${encoded}`,
      `/_remote/${TOKEN.slice(1)}/${encoded}`,
      // A document id is not a token.
      `/_remote/0f8fad5b-d9cb-469f-a165-70867728950e/${encoded}`,
      `/_remote/${TOKEN}/${encoded}/x`,
      `/_remote/${TOKEN}/${encoded}=`,
      `/_remote/${TOKEN}/%41`,
      `/_asset/${TOKEN}/${encoded}`,
      // Not UTF-8.
      `/_remote/${TOKEN}/_w`,
      remoteImagePath(TOKEN, "x".repeat(MAX_REMOTE_IMAGE_SRC + 1)),
    ])
      expect(parseRemoteImagePath(bad)).toBeNull();
    expect(isRemoteImagePath("/_remoteX")).toBe(false);
    expect(isRemoteImageToken(TOKEN)).toBe(true);
    expect(isRemoteImageToken("")).toBe(false);
  });
});
