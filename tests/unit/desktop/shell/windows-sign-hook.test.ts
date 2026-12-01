import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The two-pass Windows release (P3.2): electron-builder's sign hook moves
// NSIS's own binaries out of the first build and the signed copies into
// the second, and fails on anything it can't prove is the same file.
const { sign, MANIFEST } = (await import(
  "../../../../desktop/build/windows-sign-hook.mjs"
)) as {
  sign: (configuration: { path: string }) => Promise<void>;
  MANIFEST: string;
};

const root = mkdtempSync(path.join(tmpdir(), "windows-sign-hook-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const saved = {
  mode: process.env.TINYDOCY_SIGN_HOOK,
  dir: process.env.TINYDOCY_SIGN_HOOK_DIR,
};
afterEach(() => {
  process.env.TINYDOCY_SIGN_HOOK = saved.mode;
  process.env.TINYDOCY_SIGN_HOOK_DIR = saved.dir;
  if (saved.mode === undefined) delete process.env.TINYDOCY_SIGN_HOOK;
  if (saved.dir === undefined) delete process.env.TINYDOCY_SIGN_HOOK_DIR;
});

const hex = (body: string) => createHash("sha256").update(body).digest("hex");

let n = 0;
/** A build's staging folder with NSIS's binaries, as electron-builder has them. */
const build = (files: Record<string, string>) => {
  const dir = path.join(root, `build-${n++}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), body);
  }
  return dir;
};

const UNINSTALLER = "tinydocy-1.0.0-setup.__uninstaller.exe";
const NSIS = { "elevate.exe": "elevate", [UNINSTALLER]: "uninstaller" };

const setMode = (mode: string, dir: string) => {
  process.env.TINYDOCY_SIGN_HOOK = mode;
  process.env.TINYDOCY_SIGN_HOOK_DIR = dir;
};

/** Harvests a build into a fresh folder and "signs" the copies. */
const harvestAndSign = async () => {
  const harvest = path.join(root, `harvest-${n++}`);
  const first = build(NSIS);
  setMode("harvest", harvest);
  for (const name of Object.keys(NSIS)) {
    // electron-builder asks once per hash algorithm.
    await sign({ path: path.join(first, name) });
    await sign({ path: path.join(first, name) });
  }
  for (const name of Object.keys(NSIS)) {
    writeFileSync(
      path.join(harvest, name),
      `${readFileSync(path.join(harvest, name), "utf8")}+signed`,
    );
  }
  return harvest;
};

describe("windows sign hook", () => {
  it("harvests each NSIS binary once, with its unsigned hash", async () => {
    const harvest = path.join(root, "harvest-only");
    const first = build(NSIS);
    setMode("harvest", harvest);
    for (const name of Object.keys(NSIS)) {
      await sign({ path: path.join(first, name) });
      await sign({ path: path.join(first, name) });
    }
    expect(readFileSync(path.join(harvest, MANIFEST), "utf8")).toBe(
      `${hex("elevate")}  elevate.exe\n${hex("uninstaller")}  ${UNINSTALLER}\n`,
    );
    expect(readFileSync(path.join(harvest, "elevate.exe"), "utf8")).toBe(
      "elevate",
    );
  });

  it("swaps the signed copies into the second build", async () => {
    const harvest = await harvestAndSign();
    const second = build(NSIS);
    setMode("substitute", harvest);
    for (const name of Object.keys(NSIS)) {
      await sign({ path: path.join(second, name) });
      // A second request for the same file is a no-op.
      await sign({ path: path.join(second, name) });
      expect(readFileSync(path.join(second, name), "utf8")).toBe(
        `${NSIS[name as keyof typeof NSIS]}+signed`,
      );
    }
  });

  it("refuses a binary that differs from the harvested one", async () => {
    const harvest = await harvestAndSign();
    const second = build({ ...NSIS, "elevate.exe": "a different elevate" });
    setMode("substitute", harvest);
    await expect(
      sign({ path: path.join(second, "elevate.exe") }),
    ).rejects.toThrow("elevate.exe differs from the harvested build");
    expect(readFileSync(path.join(second, "elevate.exe"), "utf8")).toBe(
      "a different elevate",
    );
  });

  it("refuses a binary that was never harvested", async () => {
    const harvest = await harvestAndSign();
    const second = build({ "other.exe": "other" });
    setMode("substitute", harvest);
    await expect(
      sign({ path: path.join(second, "other.exe") }),
    ).rejects.toThrow("other.exe was not harvested");
  });

  it("leaves the installer to the signing job, in both modes", async () => {
    const dir = build({ "tinydocy-1.0.0-setup.exe": "installer" });
    for (const mode of ["harvest", "substitute"]) {
      setMode(mode, path.join(root, "never-written"));
      await sign({ path: path.join(dir, "tinydocy-1.0.0-setup.exe") });
    }
    expect(
      readFileSync(path.join(dir, "tinydocy-1.0.0-setup.exe"), "utf8"),
    ).toBe("installer");
  });

  it("fails without a mode or a folder", async () => {
    const dir = build({ "elevate.exe": "elevate" });
    setMode("sign", path.join(root, "x"));
    await expect(sign({ path: path.join(dir, "elevate.exe") })).rejects.toThrow(
      "must be harvest or substitute",
    );
    process.env.TINYDOCY_SIGN_HOOK = "harvest";
    delete process.env.TINYDOCY_SIGN_HOOK_DIR;
    await expect(sign({ path: path.join(dir, "elevate.exe") })).rejects.toThrow(
      "TINYDOCY_SIGN_HOOK_DIR is not set",
    );
  });
});
