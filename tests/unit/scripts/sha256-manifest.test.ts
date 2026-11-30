import { afterAll, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  listFiles,
  manifestHashProblem,
  manifestOf,
  manifestProblems,
  parseManifest,
} from "@/scripts/sha256-manifest";

const root = mkdtempSync(path.join(tmpdir(), "sha256-manifest-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const makeTree = (name: string) => {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, "_next/static"), { recursive: true });
  writeFileSync(path.join(dir, "index.html"), "<p>hi</p>");
  writeFileSync(path.join(dir, "_next/static/a.js"), "a");
  writeFileSync(path.join(dir, ".nojekyll"), "");
  return dir;
};

describe("sha256 manifest", () => {
  it("lists every file, hidden ones too, sorted with / separators", () => {
    expect(listFiles(makeTree("list"))).toEqual([
      ".nojekyll",
      "_next/static/a.js",
      "index.html",
    ]);
  });

  it("writes sha256sum lines", () => {
    const lines = manifestOf(makeTree("lines")).trimEnd().split("\n");
    expect(lines[0]).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  .nojekyll",
    );
    expect(lines).toHaveLength(3);
  });

  it("matches the folder it was written from", () => {
    const dir = makeTree("same");
    expect(manifestProblems(dir, manifestOf(dir))).toEqual([]);
  });

  it("names changed, missing and extra files", () => {
    const dir = makeTree("drift");
    const manifest = manifestOf(dir);
    writeFileSync(path.join(dir, "index.html"), "<p>changed</p>");
    unlinkSync(path.join(dir, "_next/static/a.js"));
    writeFileSync(path.join(dir, "__next.x.txt"), "x");
    expect(manifestProblems(dir, manifest)).toEqual([
      "missing: _next/static/a.js",
      "changed: index.html",
      "extra: __next.x.txt",
    ]);
  });

  it("reads sha256sum's binary marker and refuses other lines", () => {
    const hex = "0".repeat(64);
    expect(parseManifest(`${hex} *a.bin\n`).get("a.bin")).toBe(hex);
    expect(() => parseManifest("not a manifest\n")).toThrow();
  });

  it("checks the manifest's own hash against the expected one", () => {
    const manifest = manifestOf(makeTree("expect"));
    const hex = new Bun.CryptoHasher("sha256").update(manifest).digest("hex");
    expect(manifestHashProblem(manifest, hex)).toBeNull();
    expect(manifestHashProblem(`${manifest}x`, hex)).toMatch(/expected/);
    // A missing job output arrives as an empty string.
    expect(manifestHashProblem(manifest, "")).toMatch(/not a SHA-256/);
    expect(manifestHashProblem(manifest, hex.toUpperCase())).toMatch(
      /not a SHA-256/,
    );
  });

  it("fails the CLI check on a swapped manifest", () => {
    const dir = makeTree("cli");
    const file = path.join(root, "cli.sha256");
    writeFileSync(file, manifestOf(dir));
    const hex = new Bun.CryptoHasher("sha256")
      .update(manifestOf(dir))
      .digest("hex");
    const check = (...extra: string[]) =>
      Bun.spawnSync([
        "bun",
        "scripts/sha256-manifest.ts",
        "check",
        dir,
        file,
        ...extra,
      ]).exitCode;
    expect(check("--expect", hex)).toBe(0);
    expect(check("--expect", "0".repeat(64))).toBe(1);
    expect(check("--expect", "")).toBe(1);
    expect(check("--wrong")).toBe(2);
  });
});
