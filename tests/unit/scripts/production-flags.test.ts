/**
 * The bundle checks read production's flags from `deploy/production.env`
 * with `--production-flags` (#475), so CI's production-flags build is
 * checked against the flags it was built with.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkFlags,
  PRODUCTION_FLAGS_ARG,
  PRODUCTION_FLAGS_FILE,
  parseFlags,
  readProductionFlags,
} from "@/scripts/production-flags";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A checkout whose `deploy/production.env` holds `source`. */
function checkout(source: string): string {
  root = mkdtempSync(join(tmpdir(), "production-flags-"));
  mkdirSync(join(root, "deploy"));
  writeFileSync(join(root, PRODUCTION_FLAGS_FILE), source);
  return root;
}

describe("parseFlags", () => {
  it("reads KEY=value lines in order, skipping comments and blank lines", () => {
    const source = [
      "# My documents",
      "NEXT_PUBLIC_LIBRARY=1",
      "",
      "  # indented comment",
      "  NEXT_PUBLIC_COMMENTS=on  ",
      "NEXT_PUBLIC_EMPTY=",
    ].join("\n");
    expect(parseFlags(source)).toEqual([
      ["NEXT_PUBLIC_LIBRARY", "1"],
      ["NEXT_PUBLIC_COMMENTS", "on"],
      ["NEXT_PUBLIC_EMPTY", ""],
    ]);
  });

  it("throws on a line that isn't an assignment, naming the file", () => {
    expect(() => parseFlags("NEXT_PUBLIC_LIBRARY 1")).toThrow(
      `${PRODUCTION_FLAGS_FILE}: not KEY=value: NEXT_PUBLIC_LIBRARY 1`,
    );
    expect(() => parseFlags("export NEXT_PUBLIC_LIBRARY=1", "x.env")).toThrow(
      "x.env: not KEY=value",
    );
    expect(() => parseFlags("next_public_library=1")).toThrow();
  });

  it("parses the tracked file", () => {
    const flags = readProductionFlags();
    expect(Object.keys(flags).length).toBeGreaterThan(0);
    for (const key of Object.keys(flags)) expect(key).toMatch(/^[A-Z]/);
  });
});

describe("checkFlags", () => {
  const env = { NEXT_PUBLIC_LIBRARY: "0", NEXT_PUBLIC_WEB_SETTINGS: "1" };

  it("reads the process env for the default build", () => {
    const dir = checkout("NEXT_PUBLIC_LIBRARY=1\n");
    expect(checkFlags(["bun", "check.ts"], env, dir)).toEqual({
      production: false,
      env,
    });
  });

  it("reads only production's file with --production-flags", () => {
    const dir = checkout("NEXT_PUBLIC_LIBRARY=1\nNEXT_PUBLIC_COMMENTS=on\n");
    const flags = checkFlags(
      ["bun", "check.ts", "--dir", ".next", PRODUCTION_FLAGS_ARG],
      env,
      dir,
    );
    expect(flags.production).toBe(true);
    // The process env's values never leak in: the build was made with the
    // file's flags alone.
    expect(flags.env).toEqual({
      NEXT_PUBLIC_LIBRARY: "1",
      NEXT_PUBLIC_COMMENTS: "on",
    });
  });

  it("fails closed when the file is missing or malformed", () => {
    root = mkdtempSync(join(tmpdir(), "production-flags-"));
    expect(() => checkFlags([PRODUCTION_FLAGS_ARG], env, root)).toThrow();
    const dir = checkout("NEXT_PUBLIC_LIBRARY: 1\n");
    expect(() => checkFlags([PRODUCTION_FLAGS_ARG], env, dir)).toThrow(
      "not KEY=value",
    );
  });
});
