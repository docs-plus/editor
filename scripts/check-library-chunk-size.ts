/**
 * Library route bundle fence (web library §7.3, W4): the lazy `LibraryRoot`
 * chunk group (`components/library-web`, the web adapters, the lease and
 * everything only the library loads) may not grow past
 * `LIBRARY_CHUNK_BASELINE_BYTES` plus the ledger, gzipped. The editor's own
 * group is fenced by `check-editor-chunk-size.ts`; this one never counts it.
 *
 * As with the editor fence, the budget is a tripwire, not a gate on
 * features (AGENTS.md): a PR that grows the group measures it with clean
 * builds, adds a ledger line below and raises `LIBRARY_CHUNK_LEDGER_BYTES`
 * by the same amount. Keep lazy what is cheap to keep lazy (the spec names
 * `fflate`, import, tag dialogs, Settings › Storage and the backup folder).
 *
 * Usage: `bun scripts/check-library-chunk-size.ts [--dir .next]` after
 * `bun run build`. Exits 1 when over budget or when the chunk is not found.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Gzipped bytes of the `LibraryRoot` group when W4 set the fence (5 files:
 * the root, the lease session and banner, the basic list, its CSS; clean
 * build on f3f33b1 plus W3 and W4).
 */
export const LIBRARY_CHUNK_BASELINE_BYTES = 20_866;
/**
 * Growth allowed since W4, one measured line per PR (gz):
 * - W5 library UI: +75,021 B. The shared `components/library` UI on the
 *   web adapters (files sidebar and tree, lists with sort, group and
 *   filter, drag and drop, Quick Open, Move to…, the tag dialogs and item
 *   menus, as desktop loads them), `IdbDocumentIndex`, the This browser
 *   chip; clean builds 20,866 → 95,887 B. Follow-up: lazy-load Move to…
 *   and the tag dialogs (shared with desktop).
 */
export const LIBRARY_CHUNK_LEDGER_BYTES = 75_021;
export const LIBRARY_CHUNK_BUDGET_BYTES =
  LIBRARY_CHUNK_BASELINE_BYTES + LIBRARY_CHUNK_LEDGER_BYTES;

/** Only `library-root.tsx` renders this string (the sandbox link). */
const LIBRARY_MARKER = "Everyone can see and edit these";
const LOADER_ARRAY = /Promise\.all\(\[([^\]]*)\]/g;
const CHUNK_PATH = /"(static\/chunks\/[^"]+)"/g;

export interface LibraryChunkReport {
  files: string[];
  gzipBytes: number;
}

const gzipSize = (path: string) =>
  Bun.gzipSync(new Uint8Array(readFileSync(path))).byteLength;

/** Measures the `LibraryRoot` chunk group of a `next build` output. */
export function measureLibraryChunk(nextDir: string): LibraryChunkReport {
  const chunksDir = join(nextDir, "static", "chunks");
  const scripts = readdirSync(chunksDir).filter((name) => name.endsWith(".js"));
  const sources = new Map(
    scripts.map((name) => [name, readFileSync(join(chunksDir, name), "utf8")]),
  );
  const root = scripts.find((name) =>
    sources.get(name)?.includes(LIBRARY_MARKER),
  );
  if (!root) throw new Error(`No chunk contains "${LIBRARY_MARKER}".`);

  const rootPath = `static/chunks/${root}`;
  let group = [rootPath];
  for (const source of sources.values()) {
    for (const [, list] of source.matchAll(LOADER_ARRAY)) {
      const paths = [...list.matchAll(CHUNK_PATH)].map((match) => match[1]);
      if (paths.includes(rootPath) && paths.length > group.length)
        group = paths;
    }
  }
  const gzipBytes = group.reduce(
    (total, path) => total + gzipSize(join(nextDir, path)),
    0,
  );
  return { files: group, gzipBytes };
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const { files, gzipBytes } = measureLibraryChunk(nextDir);
  const bytes = (n: number) => `${n.toLocaleString("en-US")} B`;
  console.log(
    `Library chunk group (${files.length} files): ${bytes(gzipBytes)} gz`,
  );
  for (const file of files) console.log(`  ${file}`);
  console.log(
    `Budget ${bytes(LIBRARY_CHUNK_BUDGET_BYTES)} (${bytes(LIBRARY_CHUNK_BUDGET_BYTES - gzipBytes)} left)`,
  );
  if (gzipBytes > LIBRARY_CHUNK_BUDGET_BYTES) {
    console.error(
      "The library chunk is over budget: lazy-load the new surface, or record a ledger line.",
    );
    process.exit(1);
  }
}

if (import.meta.main) main();
