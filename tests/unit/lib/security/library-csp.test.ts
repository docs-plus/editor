/**
 * My documents' CSP, routing and inline-script hashes (web library §5.5,
 * W4): no third-party host, no socket, inline scripts by hash only.
 */
import { describe, expect, it } from "bun:test";

import robots from "@/app/robots";
import { buildLibraryContentSecurityPolicy } from "@/lib/security/content-security-policy";
import {
  inlineScripts,
  parseLibraryCspFile,
} from "@/lib/security/library-csp-file";
import { routeLibrary } from "@/lib/security/library-route";
import { librarySharingOrigins } from "@/lib/sharing/hocus-http-origin";
import { libraryScriptHashes, scriptHash } from "@/scripts/library-csp";

const directive = (csp: string, name: string) =>
  csp
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1) ?? [];

const HASH = "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";

describe("buildLibraryContentSecurityPolicy", () => {
  it("allows inline scripts by hash only, and no third-party script host", () => {
    const csp = buildLibraryContentSecurityPolicy({
      nodeEnv: "production",
      scriptHashes: [HASH],
    });
    expect(directive(csp, "script-src")).toEqual(["'self'", `'${HASH}'`]);
    expect(csp).not.toMatch(/twitter|twimg|google/);
    expect(directive(csp, "connect-src")).toEqual(["'self'"]);
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(csp, "frame-src")).toContain("https://www.youtube.com");
    expect(directive(csp, "frame-src").join(" ")).not.toMatch(/twitter/);
  });

  it("allows no inline script in production without hashes", () => {
    const csp = buildLibraryContentSecurityPolicy({
      nodeEnv: "production",
      scriptHashes: null,
    });
    expect(directive(csp, "script-src")).toEqual(["'self'"]);
  });

  it("opens connect-src to the Hocus origins only while sharing is on (W10)", () => {
    const csp = buildLibraryContentSecurityPolicy({
      nodeEnv: "production",
      scriptHashes: [HASH],
      connectOrigins: ["wss://ws.tiny.docs.plus", "https://ws.tiny.docs.plus"],
    });
    expect(directive(csp, "connect-src")).toEqual([
      "'self'",
      "wss://ws.tiny.docs.plus",
      "https://ws.tiny.docs.plus",
    ]);
    expect(directive(csp, "script-src")).toEqual(["'self'", `'${HASH}'`]);
  });

  it("adds the Hocus origins to the proxy's CSP only when the flag is exactly 1", () => {
    const hocus = "wss://ws.tiny.docs.plus";
    for (const off of [undefined, "", "0", "true", " 1"])
      expect(
        librarySharingOrigins({
          NEXT_PUBLIC_LIBRARY_SHARING: off,
          NEXT_PUBLIC_HOCUS_URL: hocus,
        }),
      ).toEqual([]);
    expect(
      librarySharingOrigins({
        NEXT_PUBLIC_LIBRARY_SHARING: "1",
        NEXT_PUBLIC_HOCUS_URL: hocus,
      }),
    ).toEqual([hocus, "https://ws.tiny.docs.plus"]);
    // A socket URL that isn't ws(s) opens nothing.
    expect(
      librarySharingOrigins({
        NEXT_PUBLIC_LIBRARY_SHARING: "1",
        NEXT_PUBLIC_HOCUS_URL: "https://evil.example",
      }),
    ).toEqual([]);
  });

  it("lets the dev server evaluate and hot-reload", () => {
    const csp = buildLibraryContentSecurityPolicy({
      nodeEnv: "development",
      scriptHashes: [HASH],
    });
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "connect-src")).toContain("ws:");
  });
});

describe("library inline-script hashes", () => {
  it("hashes inline scripts only, skipping src scripts and JSON data", () => {
    const html = [
      "<script>a()</script>",
      '<script src="/x.js"></script>',
      '<script type="application/ld+json">{"x":1}</script>',
      '<script id="b">self.__next_f.push([1,"x"])</script>',
      "<script>a()</script>",
    ].join("");
    expect(inlineScripts(html)).toEqual([
      "a()",
      'self.__next_f.push([1,"x"])',
      "a()",
    ]);
    expect(libraryScriptHashes(html)).toEqual([
      scriptHash("a()"),
      scriptHash('self.__next_f.push([1,"x"])'),
    ]);
    // The CSP hash of the empty script, as browsers compute it.
    expect(scriptHash("")).toBe(HASH);
  });

  it("reads back only a well-formed hash file", () => {
    expect(
      parseLibraryCspFile(JSON.stringify({ scriptHashes: [HASH] })),
    ).toEqual([HASH]);
    expect(
      parseLibraryCspFile(JSON.stringify({ scriptHashes: [] })),
    ).toBeNull();
    expect(
      parseLibraryCspFile(
        JSON.stringify({ scriptHashes: ["'unsafe-inline'"] }),
      ),
    ).toBeNull();
    expect(parseLibraryCspFile("{}")).toBeNull();
  });
});

describe("routeLibrary", () => {
  const sandboxOrigin = "https://tiny.docs.plus";

  it("serves /library on the sandbox origin while the library has no host", () => {
    const base = { host: "tiny.docs.plus", libraryHost: "", sandboxOrigin };
    expect(routeLibrary({ ...base, pathname: "/library" })).toEqual({
      kind: "library",
      rewrite: null,
    });
    expect(routeLibrary({ ...base, pathname: "/" })).toEqual({ kind: "pass" });
    expect(routeLibrary({ ...base, pathname: "/about" })).toEqual({
      kind: "pass",
    });
    // Joining a share (W10) is the library page too.
    expect(routeLibrary({ ...base, pathname: "/library/join" })).toEqual({
      kind: "library",
      rewrite: "/library",
    });
    expect(routeLibrary({ ...base, pathname: "/join" })).toEqual({
      kind: "pass",
    });
  });

  it("sends a join to the library host's /join, keeping the fragment", () => {
    const libraryHost = "my.tiny.docs.plus";
    const own = { host: "my.tiny.docs.plus", libraryHost, sandboxOrigin };
    expect(routeLibrary({ ...own, pathname: "/join" })).toEqual({
      kind: "library",
      rewrite: "/library",
    });
    expect(routeLibrary({ ...own, pathname: "/library/join" })).toEqual({
      kind: "redirect",
      location: "/join",
    });
    expect(
      routeLibrary({
        host: "tiny.docs.plus",
        libraryHost,
        sandboxOrigin,
        pathname: "/library/join",
      }),
    ).toEqual({ kind: "redirect", location: "https://my.tiny.docs.plus/join" });
  });

  it("gives the library host only the library, and sends the sandbox's /library there", () => {
    const libraryHost = "my.tiny.docs.plus";
    const own = { host: "my.tiny.docs.plus", libraryHost, sandboxOrigin };
    expect(routeLibrary({ ...own, pathname: "/" })).toEqual({
      kind: "library",
      rewrite: "/library",
    });
    expect(routeLibrary({ ...own, pathname: "/library" })).toEqual({
      kind: "redirect",
      location: "/",
    });
    expect(routeLibrary({ ...own, pathname: "/about" })).toEqual({
      kind: "redirect",
      location: "https://tiny.docs.plus/about",
    });
    expect(
      routeLibrary({
        host: "tiny.docs.plus",
        libraryHost,
        sandboxOrigin,
        pathname: "/library",
      }),
    ).toEqual({ kind: "redirect", location: "https://my.tiny.docs.plus/" });
  });
});

describe("robots", () => {
  it("never lets crawlers into My documents", () => {
    const rules = robots().rules;
    const list = Array.isArray(rules) ? rules : [rules];
    const disallowed = list.flatMap((rule) =>
      Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow],
    );
    expect(disallowed.some((path) => path === "/" || path === "/library")).toBe(
      true,
    );
  });
});
