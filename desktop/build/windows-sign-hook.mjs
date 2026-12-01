/**
 * electron-builder's Windows `sign` hook for the two-pass release build
 * (P3.2, release-desktop.yml). electron-builder runs only in jobs with no
 * secrets, so this hook never signs. It moves files in and out of the
 * build instead:
 *
 * - `harvest`: the first NSIS build (in `package`) hands over every binary
 *   NSIS makes and would sign (`elevate.exe`, the uninstaller). The hook
 *   copies each one into TINYDOCY_SIGN_HOOK_DIR and records its SHA-256 in
 *   `unsigned.sha256` there. `sign-windows-app` then signs those copies in
 *   the `desktop-release` environment.
 * - `substitute`: the second NSIS build (in `installer-windows`) makes the
 *   same binaries again. They're byte-identical, because NSIS output
 *   depends on the script and version, not the app payload (checked
 *   2026-11-30). The hook swaps in the signed copy, but only for a file
 *   whose bytes match the harvested original. Any other file fails the
 *   build, so nothing unsigned slips into the installer.
 *
 * The installer itself (`*-setup.exe`) is left alone in both modes:
 * `sign-installer` signs it after the build.
 *
 *   bun electron-builder … -c.win.signtoolOptions.sign=./windows-sign-hook.mjs
 *   TINYDOCY_SIGN_HOOK=harvest|substitute TINYDOCY_SIGN_HOOK_DIR=<dir>
 *
 * Plain JavaScript (an ES module): electron-builder loads the hook itself.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { basename, join } from "node:path";

export const MANIFEST = "unsigned.sha256";

const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** The installer, which `sign-installer` signs after the build. */
const isInstaller = (name) =>
  name.endsWith("-setup.exe") && !name.includes("__uninstaller");

/** `unsigned.sha256` (`<hex>  <name>` lines) → name → hex. */
function readManifest(dir) {
  const entries = new Map();
  const file = join(dir, MANIFEST);
  if (!existsSync(file)) return entries;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (match) entries.set(match[2], match[1]);
  }
  return entries;
}

/**
 * @param {{ path: string }} configuration electron-builder's sign request.
 * (Its second argument is the packager, so the settings come from the
 * environment, read on each call.)
 */
export async function sign(configuration) {
  const env = process.env;
  const file = configuration.path;
  const name = basename(file);
  if (isInstaller(name)) return;
  const mode = env.TINYDOCY_SIGN_HOOK;
  const dir = env.TINYDOCY_SIGN_HOOK_DIR;
  if (!dir) throw new Error("TINYDOCY_SIGN_HOOK_DIR is not set");
  const entries = readManifest(dir);

  if (mode === "harvest") {
    // electron-builder may ask twice (once per hash algorithm).
    if (entries.has(name)) return;
    mkdirSync(dir, { recursive: true });
    copyFileSync(file, join(dir, name));
    appendFileSync(join(dir, MANIFEST), `${sha256(file)}  ${name}\n`);
    return;
  }

  if (mode === "substitute") {
    const unsigned = entries.get(name);
    const signed = join(dir, name);
    if (!unsigned || !existsSync(signed))
      throw new Error(`${name} was not harvested, so it has no signed copy`);
    const actual = sha256(file);
    // A second request for a file already swapped.
    if (actual === sha256(signed)) return;
    if (actual !== unsigned)
      throw new Error(`${name} differs from the harvested build`);
    copyFileSync(signed, file);
    return;
  }

  throw new Error(`TINYDOCY_SIGN_HOOK must be harvest or substitute`);
}

// electron-builder calls the module's default export.
export default sign;
