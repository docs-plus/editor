/**
 * The desktop export's output check (architecture §3.1, §11), run by
 * `scripts/build-desktop.ts` after `next build`.
 *
 * Nothing moves to keep web-only routes out: the desktop target's
 * `pageExtensions` match only `*.desktop.tsx` files (`next.config.ts`), so
 * every plain web page, route handler and metadata file is invisible to it.
 * This check proves that on the output.
 */
import { readdirSync, readFileSync } from "node:fs";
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
    if (name.startsWith("__next.") && !name.endsWith(".txt")) {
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
