import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

import { GA_MEASUREMENT_ID } from "./lib/analytics-config";
import { libraryOriginProblem } from "./lib/library/origin-guards";
import { SANDBOX_TAB_ICON_REWRITES } from "./lib/pwa-icons";
import { buildContentSecurityPolicy } from "./lib/security/content-security-policy";
import { hocusHttpOrigin } from "./lib/sharing/hocus-http-origin";

function resolveBuildId(): string {
  const fromEnv = process.env.NEXT_PUBLIC_BUILD_ID?.trim();
  if (fromEnv) return fromEnv;
  try {
    const sha = execSync("git rev-parse --short=12 HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    if (sha) return sha;
  } catch {
    // not a git checkout (e.g. a source tarball)
  }
  const pkg = JSON.parse(readFileSync("./package.json", "utf8")) as {
    version: string;
  };
  return pkg.version;
}

// The one build-time switch between the two renderers (desktop
// architecture §3.1 step 1). `bun run build:desktop` sets it.
const isDesktop = process.env.NEXT_PUBLIC_APP_TARGET === "desktop";

/** A worker's URL from `public/workers/manifest.json`, or "" when none was built. */
function workerUrl(key: string): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), "public/workers/manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    return typeof manifest[key] === "string" ? manifest[key] : "";
  } catch {
    return "";
  }
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_ID: resolveBuildId(),
    // Always defined, so the bundler inlines it and drops the other target's
    // branches; an unset NEXT_PUBLIC_* stays a runtime lookup.
    NEXT_PUBLIC_APP_TARGET: process.env.NEXT_PUBLIC_APP_TARGET ?? "web",
    // Same for Find (P2.11): a build with `0` drops the key listener.
    NEXT_PUBLIC_FIND: process.env.NEXT_PUBLIC_FIND ?? "",
    // And the pseudo-locales (languages design §3.12): dev and CI only, so
    // a production build drops their loader, catalogs and formatter.
    NEXT_PUBLIC_PSEUDO_LOCALES: process.env.NEXT_PUBLIC_PSEUDO_LOCALES ?? "",
    // The desktop product pages (/releases; brand design B6): off until
    // Gate 5, read by both targets (the About pane's "All releases").
    NEXT_PUBLIC_PRODUCT_PAGES: process.env.NEXT_PUBLIC_PRODUCT_PAGES ?? "",
    // Phone keyboards (M19, `lib/prose-typing.ts`): `off`, `caps` or `on`.
    NEXT_PUBLIC_PROSE_AUTOCORRECT:
      process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT ?? "off",
    // Presence (P4.7) in the sandbox: off unless `1` (lands dark), and
    // defined so a build without it drops the loader.
    NEXT_PUBLIC_PRESENCE: process.env.NEXT_PUBLIC_PRESENCE ?? "",
    // Touch organise (M22): the outline on phones, its row ⋯ menus and
    // long-press drag on touch. `1` turns it on; dark by default.
    NEXT_PUBLIC_TOUCH_ORGANISE: process.env.NEXT_PUBLIC_TOUCH_ORGANISE ?? "",
    // The web Settings dialog (W13): `1` turns on its entry points (⋯ ›
    // Settings…, the palette, Page settings…); dark until its design review,
    // and defined so a build without it drops them and the dialog's import.
    NEXT_PUBLIC_WEB_SETTINGS: process.env.NEXT_PUBLIC_WEB_SETTINGS ?? "",
    // Tablets (M27, `lib/input-modality.ts`): `1` turns on tooltips for a
    // trackpad and shortcut glyphs after a hardware key press on touch.
    NEXT_PUBLIC_TABLET_INPUT: process.env.NEXT_PUBLIC_TABLET_INPUT ?? "",
    // Comments (P4.10) land dark: a build without `on` drops their mount,
    // and its chunks, from the editor.
    NEXT_PUBLIC_COMMENTS: process.env.NEXT_PUBLIC_COMMENTS ?? "",
    // "dev" only for a desktop-target `next dev` over the dev storage host
    // (the `local` project); defined so release builds drop that branch.
    NEXT_PUBLIC_DESKTOP_BRIDGE: process.env.NEXT_PUBLIC_DESKTOP_BRIDGE ?? "",
    // My documents (web library §2.8): defined, and trimmed once here, so
    // every inline `=== "1"` check agrees and a build with it off drops
    // the library.
    NEXT_PUBLIC_LIBRARY: process.env.NEXT_PUBLIC_LIBRARY?.trim() ?? "",
    // My documents' own origin, for "Copy to My documents" (W9): from
    // LIBRARY_HOST, or set directly (tests); "" while it shares this site's.
    NEXT_PUBLIC_LIBRARY_ORIGIN:
      process.env.NEXT_PUBLIC_LIBRARY_ORIGIN?.trim() ||
      (process.env.LIBRARY_HOST?.trim()
        ? `https://${process.env.LIBRARY_HOST.trim()}`
        : ""),
    // Sharing from My documents (W10): `1` adds Share, Manage sharing and
    // joining to the library, and opens its CSP to the Hocus origins. It
    // needs NEXT_PUBLIC_LIBRARY=1 and NEXT_PUBLIC_SHARES=1; a build without
    // it drops the share UI and host from the library.
    NEXT_PUBLIC_LIBRARY_SHARING:
      process.env.NEXT_PUBLIC_LIBRARY_SHARING?.trim() ?? "",
    // The Markdown paste worker's content-hashed URL (scripts/build-workers.ts).
    NEXT_PUBLIC_PASTE_WORKER_URL: workerUrl("markdownPaste"),
  },
  // Desktop routes are an allowlist: only `*.desktop.tsx` files (the root
  // page, and re-exports of the layout, error page and /about). Every plain
  // web page, route handler and metadata file (sitemap, manifest, Open
  // Graph image) is invisible to it, so nothing is moved for the export;
  // the web never matches `.desktop.tsx`. A plain `page.tsx` beside a
  // `page.desktop.tsx` would win, so the two lists can't overlap. The list
  // also leaves out Next's other convention files on desktop (`not-found`,
  // `global-error`, `instrumentation`, `proxy`): add a `.desktop.tsx` one
  // if desktop needs it.
  pageExtensions: isDesktop
    ? ["desktop.tsx", "desktop.ts"]
    : ["web.tsx", "web.ts", "tsx", "ts"],
  // Next 16.4+ rewrites AGENTS.md when it detects a coding agent; that file
  // holds curated repo conventions, so keep it hand-maintained.
  agentRules: false,
  // Build-time switches for Sass (CSS can't be tree-shaken by an env
  // check): `@if $touch-organise { … }` compiles touch organise's rules
  // (M22) out of a build without `NEXT_PUBLIC_TOUCH_ORGANISE=1`.
  sassOptions: {
    additionalData: `$touch-organise: ${process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1"};`,
  },
  poweredByHeader: false,
  // `next dev` only: the web library's cross-origin test serves the
  // library on 127.0.0.1 beside the sandbox on localhost (W9).
  allowedDevOrigins: ["127.0.0.1"],
  // cmdk's unused `Command.Dialog` would carry Radix Dialog into the
  // palette chunk (contract A7: palette plus cmdk within 20 KB gz).
  turbopack: {
    resolveAlias: {
      "@radix-ui/react-dialog": "./lib/cmdk-radix-dialog-stub.ts",
    },
  },
  // A static export has no server to send headers; the desktop shell sets
  // its own CSP (P2.5).
  ...(isDesktop ? {} : { headers: webHeaders, rewrites: webRewrites }),
};

/**
 * With My documents on, the sandbox's tab icons turn grey (brand design
 * §2.3, v8): the root's `favicon.ico` and `icon.svg` stay the amber files
 * the desktop export serves, and the web answers those two paths with the
 * grey ones, except on the library's own host (`LIBRARY_HOST`). The
 * library page links its amber icons itself (`LIBRARY_ICONS`).
 */
async function webRewrites() {
  if (process.env.NEXT_PUBLIC_LIBRARY?.trim() !== "1") return [];
  const libraryHost = process.env.LIBRARY_HOST?.trim();
  return {
    beforeFiles: SANDBOX_TAB_ICON_REWRITES.map((rule) => ({
      ...rule,
      ...(libraryHost
        ? { missing: [{ type: "host" as const, value: libraryHost }] }
        : {}),
    })),
    afterFiles: [],
    fallback: [],
  };
}

const hocusUrl =
  process.env.NEXT_PUBLIC_HOCUS_URL?.trim() || "ws://127.0.0.1:1234";

/**
 * `/s/[id]` (P4.3), only while `NEXT_PUBLIC_SHARES=1`: no referrer (the
 * path holds the share id), never indexed or cached, no analytics hosts,
 * and `connect-src` adds the Hocus HTTP origin for `/api/info` and images.
 * Listed after `/:path*`, so these keys win.
 */
function shareHeaders() {
  if (process.env.NEXT_PUBLIC_SHARES?.trim() !== "1") return [];
  const httpOrigin = hocusHttpOrigin(hocusUrl);
  return [
    {
      source: "/s/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
        { key: "Cache-Control", value: "no-store" },
        {
          key: "Content-Security-Policy",
          value: buildContentSecurityPolicy({
            nodeEnv: process.env.NODE_ENV,
            hocusUrl,
            gaMeasurementId: null,
            connectOrigins: httpOrigin ? [httpOrigin] : [],
          }),
        },
      ],
    },
  ];
}

async function webHeaders() {
  return [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        // Caps what embedded players can request, whatever `allow` a
        // collaborator puts on the iframe.
        {
          key: "Permissions-Policy",
          value:
            "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), payment=(), usb=(), serial=(), hid=()",
        },
        {
          key: "Content-Security-Policy",
          value: buildContentSecurityPolicy({
            nodeEnv: process.env.NODE_ENV,
            hocusUrl,
            gaMeasurementId: GA_MEASUREMENT_ID,
          }),
        },
      ],
    },
    ...shareHeaders(),
  ];
}

// Desktop is a static export loaded from app://tinydocy. Only the build
// exports: `next dev` (the `local` Playwright project) serves as usual.
/**
 * My documents belongs on its own origin (web library W-D8, Q1): on the
 * sandbox's, the sandbox's `'unsafe-inline'`, X widgets and GA could read
 * every library document. A production build with the library on needs
 * `LIBRARY_HOST`, or `LIBRARY_ALLOW_SHARED_ORIGIN=1`: local and test
 * builds, and production while the owner accepts the shared origin until
 * LIBRARY_HOST exists (2026-12-06, the deployed feature flags). Sharing
 * from it (W10) has its own override and needs the build's sync server
 * (`lib/library/origin-guards.ts`).
 */
function assertLibraryOrigin(): void {
  const env = process.env;
  const problem = libraryOriginProblem({
    NEXT_PUBLIC_LIBRARY: env.NEXT_PUBLIC_LIBRARY,
    NEXT_PUBLIC_LIBRARY_SHARING: env.NEXT_PUBLIC_LIBRARY_SHARING,
    LIBRARY_HOST: env.LIBRARY_HOST,
    LIBRARY_ALLOW_SHARED_ORIGIN: env.LIBRARY_ALLOW_SHARED_ORIGIN,
    LIBRARY_SHARING_ALLOW_SHARED_ORIGIN:
      env.LIBRARY_SHARING_ALLOW_SHARED_ORIGIN,
    NEXT_PUBLIC_HOCUS_URL: env.NEXT_PUBLIC_HOCUS_URL,
  });
  if (problem) throw new Error(problem);
}

export default function config(phase: string): NextConfig {
  if (!isDesktop && phase === PHASE_PRODUCTION_BUILD) assertLibraryOrigin();
  if (!isDesktop || phase !== PHASE_PRODUCTION_BUILD) return nextConfig;
  // The dev bridge is for `next dev` only; NODE_ENV alone can't keep it out
  // of a build (Bun), and the export check would only catch it afterwards.
  if (process.env.NEXT_PUBLIC_DESKTOP_BRIDGE === "dev") {
    throw new Error(
      "NEXT_PUBLIC_DESKTOP_BRIDGE=dev is for a desktop-target next dev only; unset it to build the desktop renderer.",
    );
  }
  return { ...nextConfig, output: "export" };
}
