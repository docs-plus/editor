import { describe, expect, it } from "bun:test";

import {
  fetchShareServerInfo,
  parseShareServerInfo,
} from "@/lib/sharing/server-info-client";

const INFO = {
  apiVersion: 1,
  serverVersion: "0.3.0",
  minDesktopSchema: 3,
  features: { shares: "on" },
  somethingNew: true,
};

describe("parseShareServerInfo (seam S3)", () => {
  it("reads the switch and the floor, ignoring unknown keys", () => {
    expect(parseShareServerInfo(INFO)).toEqual({
      kind: "ok",
      shares: "on",
      minDesktopSchema: 3,
      comments: "off",
    });
  });

  it("reads the comments switch (HOCUS_COMMENTS), junk and missing as off", () => {
    for (const comments of ["on", "readonly", "off"] as const)
      expect(
        parseShareServerInfo({ ...INFO, features: { shares: "on", comments } }),
      ).toMatchObject({ comments });
    expect(
      parseShareServerInfo({
        ...INFO,
        features: { shares: "on", comments: 1 },
      }),
    ).toMatchObject({ comments: "off" });
  });

  it("reads a missing feature as off", () => {
    expect(parseShareServerInfo({ ...INFO, features: {} })).toMatchObject({
      shares: "off",
      comments: "off",
    });
  });

  it("reads an unknown API major as newer, junk as unknown", () => {
    expect(parseShareServerInfo({ ...INFO, apiVersion: 2 })).toEqual({
      kind: "newer",
    });
    expect(parseShareServerInfo("nope")).toEqual({ kind: "unknown" });
    expect(parseShareServerInfo({ ...INFO, minDesktopSchema: "3" })).toEqual({
      kind: "unknown",
    });
  });
});

describe("fetchShareServerInfo", () => {
  it("asks without credentials or a referrer", async () => {
    let init: RequestInit | undefined;
    const info = await fetchShareServerInfo(
      "https://ws.example",
      undefined,
      (async (url: string, options: RequestInit) => {
        expect(url).toBe("https://ws.example/api/info");
        init = options;
        return Response.json(INFO);
      }) as typeof fetch,
    );
    expect(info.kind).toBe("ok");
    expect(init).toMatchObject({
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  });

  it("is unknown when the server can't be reached", async () => {
    const info = await fetchShareServerInfo(
      "https://ws.example",
      undefined,
      (async () => {
        throw new TypeError("offline");
      }) as unknown as typeof fetch,
    );
    expect(info).toEqual({ kind: "unknown" });
  });
});
