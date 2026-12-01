/**
 * Builds the desktop renderer into `out/`: the static export with
 * NEXT_PUBLIC_APP_TARGET=desktop (desktop architecture §3.1 step 1), then
 * moves a Windows build's segment-prefetch payloads into the flat layout
 * every other OS writes (#103) and checks it (`scripts/desktop-export.ts`).
 *
 *   bun run build:desktop
 */

import { join } from "node:path";

import { loadEnvConfig } from "@next/env";

import { buildBootScript } from "@/lib/prefs/boot-script";

import { buildWorkers } from "./build-workers";
import { checkDesktopExport, flattenSegmentLayout } from "./desktop-export";

async function main(): Promise<number> {
  // One env for the build and for the checks on its output: the boot
  // script inlines NEXT_PUBLIC_REMEMBER_CHOICES, and the GA ID check must
  // see an ID that `next build` reads from `.env.production` or
  // `.env.local`, not only one in the shell.
  loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
  const env: Record<string, string | undefined> = {
    ...process.env,
    NEXT_PUBLIC_APP_TARGET: "desktop",
  };
  // The paste worker is built outside Next.js (see scripts/build-workers.ts).
  await buildWorkers();
  const build = Bun.spawn(["bun", "next", "build"], {
    stdio: ["ignore", "inherit", "inherit"],
    env,
  });
  const code = await build.exited;
  if (code !== 0) return code;

  const out = join(process.cwd(), "out");
  const layout = flattenSegmentLayout(out);
  if (layout.moved.length > 0)
    console.log(
      `[desktop-export] moved ${layout.moved.length} segment payloads into the flat layout (#103)`,
    );
  const problems = [
    ...layout.problems,
    ...checkDesktopExport(out, {
      bootScript: buildBootScript(env.NEXT_PUBLIC_REMEMBER_CHOICES !== "0"),
      gaMeasurementId: env.NEXT_PUBLIC_GA_MEASUREMENT_ID,
    }),
  ];
  for (const problem of problems) console.error(`[desktop-export] ${problem}`);
  if (problems.length > 0) return 1;
  console.log("[desktop-export] out/ is a valid desktop renderer");
  return 0;
}

if (import.meta.main) process.exit(await main());
