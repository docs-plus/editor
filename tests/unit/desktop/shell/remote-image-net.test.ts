/**
 * Where main may fetch a remote image from (OF2 follow-up, security review
 * of #242): names are refused before resolving, every resolved address and
 * every address literal must be global (IPv4-mapped, NAT64 and 6to4
 * unwrapped), the socket connects to a checked address, and redirects go
 * through the same checks, three at most.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  fetchImageBytes,
  guardedLookup,
  hostToResolve,
  isFetchableUrl,
  isGlobalAddress,
  MAX_REDIRECTS,
  redirectTarget,
} from "@/desktop/main/remote-image-net";
import { contractImage } from "@/tests/helpers/blob-store-contract";

describe("isGlobalAddress", () => {
  test.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "[2606:4700:4700::1111]",
    "2a00:1450:4001:80b::200e",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ])("%s is global", (address) => {
    expect(isGlobalAddress(address)).toBe(true);
  });

  test.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.8",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::127.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "[64:ff9b::a9fe:a9fe]",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:a9fe:a9fe::1",
    "2001::1",
    "2001:db8::1",
    "100::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "fec0::1",
    "ff02::1",
    "not an address",
    "",
  ])("%s is not global", (address) => {
    expect(isGlobalAddress(address)).toBe(false);
  });
});

describe("names and URLs", () => {
  test("names refused before any lookup", () => {
    for (const host of [
      "localhost",
      "localhost.",
      "localhost..",
      "printer.local...",
      "app.localhost",
      "router",
      "router.",
      "printer.local",
      "metadata.google.internal",
      "nas.lan",
      "tv.home.arpa",
      "",
    ])
      expect(hostToResolve(host)).toBeNull();
    expect(hostToResolve("Example.COM.")).toBe("example.com");
    // These resolve to loopback or link-local: the lookup refuses them.
    for (const host of [
      "127.0.0.1.nip.io",
      "169.254.169.254.nip.io",
      "localtest.me",
    ])
      expect(hostToResolve(host)).toBe(host);
  });

  test("isFetchableUrl: scheme, credentials, names and address literals", () => {
    expect(isFetchableUrl("https://example.com/a.png")).toBe(true);
    expect(isFetchableUrl("http://example.com:8080/a.png")).toBe(true);
    expect(isFetchableUrl("https://8.8.8.8/a.png")).toBe(true);
    for (const src of [
      "http://localhost./a.png",
      "http://router/a.png",
      "http://printer.local/a.png",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.1/a.png",
      "http://2130706433/a.png",
      "http://0x7f000001/a.png",
      "http://198.18.0.1/a.png",
      "http://[64:ff9b::a9fe:a9fe]/a.png",
      "http://[2002:7f00:1::]/a.png",
      "http://[fec0::1]/a.png",
      "http://[::ffff:127.0.0.1]/a.png",
      "https://user:pass@example.com/a.png",
      "ftp://example.com/a.png",
      "file:///etc/passwd",
      "data:image/png;base64,AA==",
      "app://tinydocy/_remote/x",
      "not a url",
    ])
      expect(isFetchableUrl(src)).toBe(false);
  });

  test("the test hook lets one exact host:port through, nothing else", () => {
    const rules = { exemptAuthority: "127.0.0.1:4599" };
    expect(isFetchableUrl("http://127.0.0.1:4599/a.png", rules)).toBe(true);
    expect(isFetchableUrl("http://127.0.0.1:4600/a.png", rules)).toBe(false);
    expect(isFetchableUrl("http://localhost:4599/a.png", rules)).toBe(false);
    expect(isFetchableUrl("http://10.0.0.1/a.png", rules)).toBe(false);
  });
});

describe("redirectTarget", () => {
  const from = (href: string) => new URL(href);
  test("resolves relative locations and never downgrades https", () => {
    expect(redirectTarget(from("https://a.example/x"), "/y.png")?.href).toBe(
      "https://a.example/y.png",
    );
    expect(
      redirectTarget(from("https://a.example/x"), "https://b.example/y")?.href,
    ).toBe("https://b.example/y");
    expect(
      redirectTarget(from("http://a.example/x"), "https://b.example/y")?.href,
    ).toBe("https://b.example/y");
    expect(
      redirectTarget(from("https://a.example/x"), "http://b.example/y"),
    ).toBe(null);
    expect(
      redirectTarget(from("https://a.example/x"), "ftp://b.example/y"),
    ).toBe(null);
    expect(redirectTarget(from("https://a.example/x"), "http://[")).toBe(null);
  });
});

describe("guardedLookup", () => {
  const lookupWith = (addresses: { address: string; family: number }[]) =>
    new Promise<{ error: unknown; result: unknown }>((resolve) =>
      guardedLookup((_host, callback) => callback(null, addresses))(
        "images.example.com",
        { all: true },
        (error, result) => resolve({ error, result }),
      ),
    );

  test("refuses loopback, a mapped private address and a mixed answer", async () => {
    for (const answer of [
      [{ address: "127.0.0.1", family: 4 }],
      [{ address: "::ffff:10.0.0.1", family: 6 }],
      [
        { address: "93.184.216.34", family: 4 },
        { address: "192.168.0.10", family: 4 },
      ],
      [],
    ]) {
      const { error } = await lookupWith(answer);
      expect((error as { code?: string })?.code).toBe("ENOTGLOBAL");
    }
  });

  test("answers with the checked addresses only", async () => {
    const answer = [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ];
    expect(await lookupWith(answer)).toEqual({ error: null, result: answer });
    const single = await new Promise<unknown[]>((resolve) =>
      guardedLookup((_host, callback) => callback(null, answer))(
        "images.example.com",
        {},
        (_error, address, family) => resolve([address, family]),
      ),
    );
    expect(single).toEqual(["93.184.216.34", 4]);
  });
});

describe("fetchImageBytes", () => {
  const png = contractImage(9);
  let allowed: Server;
  let other: Server;
  let allowedPort = 0;
  let otherPort = 0;
  const otherHits: string[] = [];

  beforeAll(async () => {
    allowed = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://x");
      const to = url.searchParams.get("to");
      if (to) {
        response.writeHead(302, { location: to });
        response.end();
        return;
      }
      if (url.pathname === "/hops") {
        const n = Number(url.searchParams.get("n"));
        response.writeHead(302, {
          location: n > 0 ? `/hops?n=${n - 1}` : "/a.png",
        });
        response.end();
        return;
      }
      if (url.pathname === "/hang") return; // never answers
      if (url.pathname === "/stream") {
        // Chunked, no content-length: the cap applies while reading.
        response.writeHead(200, { "content-type": "image/png" });
        const chunk = Buffer.alloc(1024);
        const timer = setInterval(() => response.write(chunk), 1);
        response.on("close", () => clearInterval(timer));
        return;
      }
      if (url.pathname === "/endless-302" || url.pathname === "/endless-500") {
        const redirect = url.pathname === "/endless-302";
        response.writeHead(redirect ? 302 : 500, {
          ...(redirect ? { location: "/a.png?again=1" } : {}),
        });
        const timer = setInterval(() => response.write(Buffer.alloc(1024)), 1);
        response.on("close", () => clearInterval(timer));
        return;
      }
      if (url.pathname === "/big") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(Buffer.alloc(4096));
        return;
      }
      response.writeHead(200, { "content-type": "image/png" });
      response.end(Buffer.from(png));
    });
    other = createServer((request, response) => {
      otherHits.push(request.url ?? "");
      response.end(Buffer.from(png));
    });
    await new Promise<void>((r) => allowed.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    allowedPort = (allowed.address() as AddressInfo).port;
    otherPort = (other.address() as AddressInfo).port;
  });
  afterAll(() => {
    allowed.close();
    other.close();
  });

  const options = () => ({
    maxBytes: 2048,
    timeoutMs: 5000,
    exemptAuthority: `127.0.0.1:${allowedPort}`,
  });
  const base = () => `http://127.0.0.1:${allowedPort}`;

  test("fetches from the exempt test server", async () => {
    expect(await fetchImageBytes(`${base()}/a.png`, options())).toEqual(png);
  });

  test("a redirect to a refused target is never followed", async () => {
    for (const target of [
      `http://127.0.0.1:${otherPort}/x.png`,
      `http://localhost.:${otherPort}/x.png`,
      `http://[::1]:${otherPort}/x.png`,
      `http://router:${otherPort}/x.png`,
      "file:///etc/passwd",
    ]) {
      const src = `${base()}/r?to=${encodeURIComponent(target)}`;
      expect(await fetchImageBytes(src, options())).toBeNull();
    }
    expect(otherHits).toEqual([]);
  });

  test(`follows ${MAX_REDIRECTS} redirects, not more`, async () => {
    expect(
      await fetchImageBytes(`${base()}/hops?n=${MAX_REDIRECTS - 1}`, options()),
    ).toEqual(png);
    expect(
      await fetchImageBytes(`${base()}/hops?n=${MAX_REDIRECTS}`, options()),
    ).toBeNull();
  });

  test("more than maxBytes fails", async () => {
    expect(await fetchImageBytes(`${base()}/big`, options())).toBeNull();
  });

  test("the cap holds on a streamed body with no content-length", async () => {
    expect(await fetchImageBytes(`${base()}/stream`, options())).toBeNull();
  });

  test("a server that never answers fails at the timeout", async () => {
    // Bun's 5 s test timeout fails the test if the fetch hangs.
    const result = await fetchImageBytes(`${base()}/hang`, {
      ...options(),
      timeoutMs: 300,
    });
    expect(result).toBeNull();
  });

  test("an endless body on a redirect or an error is dropped, not drained", async () => {
    // Draining either body would outlast Bun's 5 s test timeout.
    for (const path of ["/endless-500", "/endless-302"]) {
      const result = await fetchImageBytes(`${base()}${path}`, {
        ...options(),
        timeoutMs: 10_000,
      });
      if (path === "/endless-500") expect(result).toBeNull();
      else expect(result).toEqual(png);
    }
  });

  test("a name resolving to loopback is refused at lookup, before connecting", async () => {
    const resolved: string[] = [];
    const result = await fetchImageBytes(
      `http://images.example.com:${otherPort}/x.png`,
      {
        maxBytes: 2048,
        timeoutMs: 5000,
        resolve: (host, callback) => {
          resolved.push(host);
          callback(null, [{ address: "127.0.0.1", family: 4 }]);
        },
      },
    );
    expect(result).toBeNull();
    expect(resolved).toEqual(["images.example.com"]);
    expect(otherHits).toEqual([]);
  });
});
