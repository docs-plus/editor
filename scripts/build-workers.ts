/**
 * Builds the app's Web Workers outside Next.js (P2.12 paste worker):
 * `public/workers/markdown-paste.js`.
 *
 * Why not `new Worker(new URL("./paste-worker.ts", import.meta.url))`:
 * the worker parses with the editor's schema, so it shares most of its
 * modules with the editor, and Turbopack then re-chunks the editor group
 * around them: +117 KB gz of first load, measured. Built here, the worker
 * is a separate file the paste rule loads by URL when the browser is idle.
 *
 * Runs on `bun install` (postinstall), `bun run dev`, `bun run build`,
 * `make dev` and the desktop build. `public/workers/` is not tracked.
 *
 *   bun scripts/build-workers.ts
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "public", "workers");

export const WORKERS = [
  { entry: "lib/markdown/paste-worker.ts", name: "markdown-paste.js" },
] as const;

export async function buildWorkers(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  for (const worker of WORKERS) {
    const result = await Bun.build({
      entrypoints: [join(ROOT, worker.entry)],
      target: "browser",
      format: "esm",
      minify: true,
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
    if (!result.success) {
      for (const log of result.logs) console.error(log);
      throw new Error(`could not build ${worker.entry}`);
    }
    await Bun.write(join(OUT, worker.name), result.outputs[0]);
  }
}

if (import.meta.main) await buildWorkers();
