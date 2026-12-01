/**
 * Project files reachable from an entry through static imports: one
 * chunk's module graph, as the bundler sees it (languages design §3.7).
 * `bun scripts/i18n/import-graph.ts [entry]` lists the editor chunk's
 * files (default entry `components/document-editor/document-editor.tsx`):
 * interface text in those files renders from the editor chunk, so it
 * goes in the `core` namespace through `t-core`'s `t`.
 *
 * Styles and JSON are listed but not scanned; dynamic `import()` starts
 * another chunk and is not followed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const LOADERS = {
  ".ts": new Bun.Transpiler({ loader: "ts" }),
  ".tsx": new Bun.Transpiler({ loader: "tsx" }),
  ".js": new Bun.Transpiler({ loader: "js" }),
} as Record<string, Bun.Transpiler | undefined>;

export const EDITOR_ENTRY = "components/document-editor/document-editor.tsx";

/** Files reachable from `entry` (relative to `root`), relative to `root`. */
export function reachable(root: string, entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const transpiler = LOADERS[path.extname(file)];
    if (!transpiler) return;
    const { imports } = transpiler.scan(readFileSync(file, "utf8"));
    for (const { path: spec, kind } of imports) {
      if (kind !== "import-statement") continue;
      if (!spec.startsWith("@/") && !spec.startsWith(".")) continue;
      if (spec.includes("node_modules/")) continue;
      const resolved = Bun.resolveSync(spec, path.dirname(file));
      if (!resolved.includes("/node_modules/")) visit(resolved);
    }
  };
  visit(path.join(root, entry));
  return new Set([...seen].map((file) => path.relative(root, file)));
}

if (import.meta.main) {
  const root = path.join(import.meta.dir, "..", "..");
  const entry = process.argv[2] ?? EDITOR_ENTRY;
  for (const file of [...reachable(root, entry)].sort()) console.log(file);
}
