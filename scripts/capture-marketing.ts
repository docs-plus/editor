/**
 * Regenerates the `/download` screenshots (brand design §4.7, B8):
 *
 *   bun run build:desktop
 *   bun desktop/build/build.ts --flavor test
 *   TINYDOCY_HIDDEN=1 bun scripts/capture-marketing.ts
 *
 * It runs `tests/electron/marketing.spec.ts` with `CAPTURE_MARKETING=1`
 * (the desktop app with fictional sample documents, at 2×, light and dark)
 * into `app/download/_media/`, then checks every shot in
 * `app/download/_media/shots.ts` exists in both schemes and prints the
 * masters' sizes. Run it each minor release; commit the PNGs.
 */
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { MARKETING_SHOTS } from "../app/download/_media/shots";

const ROOT = resolve(import.meta.dir, "..");
const MEDIA = join(ROOT, "app/download/_media");

/** The PNG's pixel size, read from its IHDR chunk. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, i) => bytes[i] === byte))
    throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Every master the shot list expects, with its file name. */
export function expectedFiles(): string[] {
  return MARKETING_SHOTS.flatMap((shot) => [
    `${shot.id}-light.png`,
    `${shot.id}-dark.png`,
  ]);
}

async function main(): Promise<number> {
  const run = Bun.spawnSync(
    [
      "bun",
      "playwright",
      "test",
      "-c",
      "playwright.electron.config.ts",
      "tests/electron/marketing.spec.ts",
    ],
    {
      cwd: ROOT,
      env: { ...process.env, CAPTURE_MARKETING: "1", CI: "" },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (!run.success) return 1;
  let missing = 0;
  for (const file of expectedFiles()) {
    const path = join(MEDIA, file);
    if (!existsSync(path)) {
      console.error(`missing ${file}`);
      missing++;
      continue;
    }
    const size = pngSize(new Uint8Array(await Bun.file(path).arrayBuffer()));
    const kb = Math.round(statSync(path).size / 1024);
    console.log(`${file}: ${size.width} × ${size.height}, ${kb} KB master`);
  }
  return missing > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
