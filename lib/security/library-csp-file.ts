/**
 * The library page's inline-script hashes, computed after `next build`
 * from the prerendered HTML (`scripts/library-csp.ts`) and read by
 * `proxy.ts` (web library §5.5, W4). Relative imports only: `proxy.ts`
 * and the build script both load it.
 */

/** Written into `.next/`, so it moves with the build it describes. */
export const LIBRARY_CSP_FILE = "library-csp.json";

const HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;

/** The hashes in the file's JSON, or null when it isn't one we wrote. */
export function parseLibraryCspFile(json: string): string[] | null {
  const parsed = JSON.parse(json) as { scriptHashes?: unknown };
  const hashes = parsed.scriptHashes;
  if (!Array.isArray(hashes) || hashes.length === 0) return null;
  return hashes.every((hash) => typeof hash === "string" && HASH.test(hash))
    ? (hashes as string[])
    : null;
}

/** Every inline `<script>` body in `html`, in order (not `src` scripts). */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  const tag = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(tag)) {
    const attributes = match[1] ?? "";
    if (/\ssrc\s*=/.test(attributes)) continue;
    // JSON data blocks never run, so need no hash.
    if (/\stype\s*=\s*"application\/(ld\+)?json"/.test(attributes)) continue;
    out.push(match[2] ?? "");
  }
  return out;
}
