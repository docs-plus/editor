/**
 * Builds the app's Web Workers outside Next.js (P2.12 paste worker):
 * `public/workers/markdown-paste.<content hash>.js`, and
 * `public/workers/manifest.json`, which `next.config.ts` reads to put the
 * URL in the build (`NEXT_PUBLIC_PASTE_WORKER_URL`).
 *
 * Content-hashed names keep deploys safe: the live checkout builds the new
 * worker (postinstall) before `.next` is swapped, and the previous
 * versions stay, so pages of the old build still find theirs. The service
 * worker caches `/workers/*.<hash>.js` like `/_next/static`.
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
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { WORKER_HASH_LENGTH } from "@/lib/pwa/sw-routing";

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "public", "workers");

export const WORKERS = [
  {
    entry: "lib/markdown/paste-worker.ts",
    name: "markdown-paste",
    key: "markdownPaste",
  },
] as const;

/** Earlier versions of each worker kept for pages of earlier builds. */
const KEEP_PREVIOUS = 4;

/** Removes all but the newest versions of `name` (and `keep`). */
function prune(name: string, keep: string): void {
  const versions = readdirSync(OUT)
    .filter((file) => file.startsWith(`${name}.`) && file.endsWith(".js"))
    .filter((file) => file !== keep)
    .map((file) => ({ file, time: statSync(join(OUT, file)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const { file } of versions.slice(KEEP_PREVIOUS))
    unlinkSync(join(OUT, file));
}

export async function buildWorkers(): Promise<Record<string, string>> {
  mkdirSync(OUT, { recursive: true });
  const manifest: Record<string, string> = {};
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
    const code = await result.outputs[0].text();
    const hash = createHash("sha256")
      .update(code)
      .digest("hex")
      .slice(0, WORKER_HASH_LENGTH);
    const file = `${worker.name}.${hash}.js`;
    await Bun.write(join(OUT, file), code);
    prune(worker.name, file);
    manifest[worker.key] = `/workers/${file}`;
  }
  await Bun.write(
    join(OUT, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

if (import.meta.main) await buildWorkers();
