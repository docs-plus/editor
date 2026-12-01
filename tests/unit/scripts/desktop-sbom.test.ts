import { describe, expect, it } from "bun:test";

import {
  buildSbom,
  closure,
  integrityToHex,
  type Lockfile,
  purlOf,
  resolveKey,
  splitId,
  timestampFrom,
} from "@/scripts/desktop-sbom";

const SHA = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;

const entry = (
  id: string,
  meta: Lockfile["packages"][string][2] = {},
): Lockfile["packages"][string] => [id, "", meta, SHA];

// app → a, @s/b; a → c@2 (nested under a), b → c@1 (hoisted), d (optional
// peer, absent); electron is a devDependency with its downloader.
const LOCK: Lockfile = {
  workspaces: {
    "": {
      name: "app",
      dependencies: { a: "^1", "@s/b": "^1" },
      devDependencies: { electron: "45.3.2", jest: "^1" },
    },
  },
  packages: {
    a: entry("a@1.0.0", { dependencies: { c: "^2" } }),
    "a/c": entry("c@2.0.0"),
    "@s/b": entry("@s/b@1.1.0", {
      dependencies: { c: "^1" },
      peerDependencies: { d: "*", a: "*" },
      optionalPeers: ["d"],
    }),
    c: entry("c@1.0.0"),
    electron: entry("electron@45.3.2", {
      dependencies: { "@electron/get": "^5" },
    }),
    "@electron/get": entry("@electron/get@5.0.0"),
    jest: entry("jest@1.0.0"),
  },
  patchedDependencies: { "c@2.0.0": "patches/c@2.0.0.patch" },
};

describe("desktop SBOM", () => {
  it("splits ids and writes npm package URLs", () => {
    expect(splitId("@s/b@1.1.0")).toEqual({ name: "@s/b", version: "1.1.0" });
    expect(splitId("c@1.0.0-beta.1")).toEqual({
      name: "c",
      version: "1.0.0-beta.1",
    });
    expect(purlOf("@s/b", "1.1.0")).toBe("pkg:npm/%40s/b@1.1.0");
    expect(purlOf("c", "1.0.0")).toBe("pkg:npm/c@1.0.0");
  });

  it("turns lockfile integrity into hex", () => {
    expect(integrityToHex(SHA)).toBe("01".repeat(64));
    expect(integrityToHex("sha1-abc")).toBeUndefined();
  });

  it("resolves a nested copy before the hoisted one", () => {
    expect(resolveKey(LOCK.packages, "a", "c")).toBe("a/c");
    expect(resolveKey(LOCK.packages, "@s/b", "c")).toBe("c");
    expect(resolveKey(LOCK.packages, "a/c", "c")).toBe("a/c");
    expect(resolveKey(LOCK.packages, "", "missing")).toBeUndefined();
  });

  it("follows dependencies and required peers, not optional peers", () => {
    const edges = closure(LOCK, ["a", "@s/b"]);
    expect([...edges.keys()].sort()).toEqual(["@s/b", "a", "a/c", "c"]);
    expect(edges.get("@s/b")?.sort()).toEqual(["a", "c"]);
  });

  const sbom = buildSbom(LOCK, {
    version: "1.0.0",
    timestamp: "2026-11-30T00:00:00.000Z",
  });
  const refs = sbom.components.map((c) => c["bom-ref"]);

  it("lists production packages and the runtime, not dev tools", () => {
    expect(refs).toEqual([
      "pkg:npm/%40s/b@1.1.0",
      "pkg:npm/a@1.0.0",
      "pkg:npm/c@1.0.0",
      "pkg:npm/c@2.0.0",
      "pkg:npm/electron@45.3.2",
    ]);
  });

  it("records hashes, scopes, patches and the runtime's kind", () => {
    const byRef = new Map(sbom.components.map((c) => [c["bom-ref"], c]));
    expect(byRef.get("pkg:npm/%40s/b@1.1.0")).toMatchObject({
      group: "@s",
      name: "b",
      hashes: [{ alg: "SHA-512", content: "01".repeat(64) }],
    });
    expect(byRef.get("pkg:npm/c@2.0.0")?.properties).toEqual([
      { name: "bun:patch", value: "patches/c@2.0.0.patch" },
    ]);
    const electron = byRef.get("pkg:npm/electron@45.3.2");
    expect(electron?.type).toBe("framework");
    expect(electron?.hashes).toBeUndefined();
  });

  it("writes the dependency graph from the app down", () => {
    const graph = new Map(sbom.dependencies.map((d) => [d.ref, d.dependsOn]));
    expect(graph.get("tinydocy")).toEqual([
      "pkg:npm/%40s/b@1.1.0",
      "pkg:npm/a@1.0.0",
      "pkg:npm/electron@45.3.2",
    ]);
    expect(graph.get("pkg:npm/a@1.0.0")).toEqual(["pkg:npm/c@2.0.0"]);
    expect(graph.get("pkg:npm/electron@45.3.2")).toEqual([]);
    expect(sbom.metadata.component).toMatchObject({ version: "1.0.0" });
  });

  it("is CycloneDX 1.6 without a serial number", () => {
    expect(sbom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.6" });
    expect("serialNumber" in sbom).toBe(false);
  });

  it("takes its time from SOURCE_DATE_EPOCH", () => {
    expect(timestampFrom("1700000000")).toBe("2023-11-14T22:13:20.000Z");
    const now = new Date("2026-11-30T00:00:00Z");
    expect(timestampFrom(undefined, now)).toBe(now.toISOString());
    expect(timestampFrom("soon", now)).toBe(now.toISOString());
  });

  it("reads the repository lockfile", async () => {
    const lock = (await import("@/bun.lock")).default as Lockfile;
    const real = buildSbom(lock, { version: "0.0.0", timestamp: "x" });
    const names = real.components.map((c) =>
      c.group ? `${c.group}/${c.name}` : c.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(["yjs", "@tiptap/core", "electron", "next"]),
    );
    // Dev tools stay out.
    expect(names).not.toContain("@biomejs/biome");
    expect(names).not.toContain("@playwright/test");
  });
});
