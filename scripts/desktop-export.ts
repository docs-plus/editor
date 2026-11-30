/**
 * The desktop export's output check (architecture §3.1, §11), run by
 * `scripts/build-desktop.ts` after `next build`.
 *
 * Nothing moves to keep web-only routes out: the desktop target's
 * `pageExtensions` match only `*.desktop.tsx` files (`next.config.ts`), so
 * every plain web page, route handler and metadata file is invisible to it.
 * This check proves that on the output.
 */
import {
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { join, relative } from "node:path";

import { GA_CONNECT_HOSTS, parseMeasurementId } from "../lib/analytics-config";
import { DEV_BRIDGE_MARKER } from "../lib/platform/desktop/dev-bridge-wire";

/** Top-level names in `out/` that belong to the web build only. */
const WEB_ONLY_OUTPUT =
  /^(api|privacy|offline|pwa-icons|llms\.txt|sitemap|robots|manifest|opengraph-image|twitter-image|apple-icon)(\.|$)/;

/**
 * GA hosts with any wildcard dropped (`google-analytics.com`): gtag.js and
 * the consent prompt never reach desktop (OF1; Gate 2 allows no request at
 * boot apart from the update check).
 */
const ANALYTICS_HOSTS = GA_CONNECT_HOSTS.map((origin) =>
  new URL(origin.replace("*.", "")).hostname.replace(/^www\./, ""),
);

/** Head tags that file-convention metadata adds; none may reach desktop. */
const WEB_ONLY_TAGS = [
  /<link rel="manifest"/,
  /<meta property="og:image"/,
  /<meta name="twitter:image"/,
  /<link rel="apple-touch-icon"/,
  /href="\/privacy"/,
];

function walk(dir: string, visit: (path: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    visit(path);
    if (entry.isDirectory()) walk(path, visit);
  }
}

/** A segment-prefetch name: `__next.<segment>…`. */
const SEGMENT_PREFIX = "__next.";

export type SegmentLayoutFix = {
  /** `[from, to]`, relative to `out/` with `/` separators. */
  moved: Array<[string, string]>;
  problems: string[];
};

/**
 * Moves the Windows segment-prefetch layout into the flat one (#103).
 *
 * Next 16.4 `output: "export"` joins a segment payload's path with the OS
 * separator where it means a dot: macOS and Linux write
 * `out/about/__next.about.__PAGE__.txt`, Windows writes
 * `out/about/__next.about/__PAGE__.txt`. The client asks for the dotted
 * name, so a Windows-built renderer's segment prefetches 404. Every file
 * under a `__next.<x>/` directory moves to `__next.<x>.<path with dots>`
 * in that directory's parent, so the export is byte-for-byte the layout
 * the other OSes write, and the protocol handler keeps serving files only
 * under the names they were exported with (`export-paths.ts`).
 *
 * Only plain files move, each within its own parent, and each emptied
 * `__next.*` directory is removed. A symlink (in a segment directory or at
 * the target name), a name already taken by different bytes, a directory
 * left non-empty or a move the OS refuses (a transient Windows `EPERM` or
 * `EBUSY`) is a problem line, which fails the build. On macOS and Linux
 * nothing moves.
 */
export function flattenSegmentLayout(outDir: string): SegmentLayoutFix {
  const fix: SegmentLayoutFix = { moved: [], problems: [] };
  const rel = (path: string) => relative(outDir, path).split(/[\\/]/).join("/");

  /** Moves every file under `nested` to `<parent>/<name>.<parts…>`. */
  const flatten = (parent: string, nested: string, parts: string[]) => {
    for (const entry of readdirSync(nested, { withFileTypes: true })) {
      const from = join(nested, entry.name);
      const name = [...parts, entry.name];
      if (entry.isSymbolicLink()) {
        fix.problems.push(`symlink in a segment directory: ${rel(from)}`);
      } else if (entry.isDirectory()) {
        flatten(parent, from, name);
      } else if (entry.isFile()) {
        const to = join(parent, name.join("."));
        try {
          const taken = lstatSync(to, { throwIfNoEntry: false });
          if (!taken) {
            renameSync(from, to);
            fix.moved.push([rel(from), rel(to)]);
          } else if (taken.isSymbolicLink()) {
            fix.problems.push(`symlink at a segment payload name: ${rel(to)}`);
          } else if (
            taken.isFile() &&
            readFileSync(to).equals(readFileSync(from))
          ) {
            rmSync(from);
            fix.moved.push([rel(from), rel(to)]);
          } else {
            fix.problems.push(
              `segment payload in both layouts, differing: ${rel(to)}`,
            );
          }
        } catch (error) {
          const code = (error as { code?: string }).code ?? String(error);
          fix.problems.push(`could not move ${rel(from)} (${code})`);
        }
      }
    }
    try {
      rmdirSync(nested);
    } catch {
      fix.problems.push(`segment directory not emptied: ${rel(nested)}`);
    }
  };

  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (entry.name.startsWith(SEGMENT_PREFIX))
        flatten(dir, path, [entry.name]);
      else visit(path);
    }
  };
  visit(outDir);
  return fix;
}

/**
 * Problems with an exported `out/`, empty when it is a valid desktop
 * renderer: no web-only route, no web metadata tag in any page, no dev
 * bridge code (architecture §11), and the flat segment-prefetch layout
 * (Windows writes `__next.<segment>/`, #103).
 * With `bootScript`, every page must also inline that exact string: the
 * desktop CSP allows inline scripts by their SHA-256, so a page whose boot
 * script differs from the hashed one would run without preferences.
 * No page, chunk, RSC payload (`.txt`) or stylesheet may hold the dev
 * bridge, name a GA host, or hold `gaMeasurementId` (the build's
 * `NEXT_PUBLIC_GA_MEASUREMENT_ID`) when it is a valid ID (OF1).
 */
export function checkDesktopExport(
  outDir: string,
  {
    bootScript,
    gaMeasurementId,
  }: { bootScript?: string; gaMeasurementId?: string } = {},
): string[] {
  const measurementId = parseMeasurementId(gaMeasurementId);
  const problems: string[] = [];
  for (const name of readdirSync(outDir)) {
    if (WEB_ONLY_OUTPUT.test(name)) problems.push(`web-only output: ${name}`);
  }
  walk(outDir, (path) => {
    const rel = relative(outDir, path);
    const name = rel.split(/[\\/]/).at(-1) ?? "";
    if (name.startsWith(SEGMENT_PREFIX) && !name.endsWith(".txt")) {
      problems.push(`nested segment directory (Windows layout): ${rel}`);
    }
    if (!/\.(html|js|txt|css)$/.test(rel)) return;
    const text = readFileSync(path, "utf8");
    if (text.includes(DEV_BRIDGE_MARKER)) {
      problems.push(`${rel} has the dev bridge`);
    }
    for (const host of ANALYTICS_HOSTS) {
      if (text.includes(host)) problems.push(`${rel} names ${host}`);
    }
    if (measurementId && text.includes(measurementId)) {
      problems.push(`${rel} has the GA measurement ID`);
    }
    if (!rel.endsWith(".html")) return;
    for (const tag of WEB_ONLY_TAGS) {
      if (tag.test(text)) problems.push(`${rel} has ${tag.source}`);
    }
    if (bootScript && !text.includes(`<script>${bootScript}</script>`)) {
      problems.push(`${rel} lacks the boot script`);
    }
  });
  return problems;
}
