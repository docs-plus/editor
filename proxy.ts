/**
 * The request proxy (Next 16). Its only job is My documents (web library
 * §5.5, W4): the library route gets its own strict CSP and no referrer,
 * and, once `LIBRARY_HOST` is set, the library's own origin (see
 * `lib/security/library-route.ts`). Every other request passes untouched.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type NextRequest, NextResponse } from "next/server";

import { buildLibraryContentSecurityPolicy } from "./lib/security/content-security-policy";
import {
  LIBRARY_CSP_FILE,
  parseLibraryCspFile,
} from "./lib/security/library-csp-file";
import { routeLibrary } from "./lib/security/library-route";
import { hocusHttpOrigin } from "./lib/sharing/hocus-http-origin";
import { SITE_URL } from "./lib/site-config";

let policy: string | null = null;
let warned = false;

/**
 * Sharing from My documents (W10) talks to Hocus: its socket and the share
 * endpoints beside it. Only while `NEXT_PUBLIC_LIBRARY_SHARING=1`.
 */
function sharingOrigins(): string[] {
  if (process.env.NEXT_PUBLIC_LIBRARY_SHARING !== "1") return [];
  const socket =
    process.env.NEXT_PUBLIC_HOCUS_URL?.trim() || "ws://127.0.0.1:1234";
  const http = hocusHttpOrigin(socket);
  return http ? [socket, http] : [];
}

/**
 * The library's CSP, with the hashes the build computed. Cached once the
 * hashes are read; without them (a dev server, or a build that skipped
 * `scripts/library-csp.ts`) it is rebuilt per request, and production
 * allows no inline script at all and says so in the log.
 */
function libraryPolicy(): string {
  if (policy) return policy;
  let scriptHashes: string[] | null = null;
  try {
    scriptHashes = parseLibraryCspFile(
      readFileSync(join(process.cwd(), ".next", LIBRARY_CSP_FILE), "utf8"),
    );
  } catch {
    scriptHashes = null;
  }
  const built = buildLibraryContentSecurityPolicy({
    nodeEnv: process.env.NODE_ENV,
    scriptHashes,
    connectOrigins: sharingOrigins(),
  });
  if (scriptHashes) policy = built;
  else if (process.env.NODE_ENV === "production" && !warned) {
    warned = true;
    console.error(
      `[library-csp] .next/${LIBRARY_CSP_FILE} is missing or malformed: My documents allows no inline script and won't start. Run bun scripts/library-csp.ts after next build.`,
    );
  }
  return built;
}

export function proxy(request: NextRequest) {
  const route = routeLibrary({
    host: request.headers.get("host") ?? "",
    pathname: request.nextUrl.pathname,
    libraryHost: process.env.LIBRARY_HOST?.trim() ?? "",
    sandboxOrigin: SITE_URL,
  });
  if (route.kind === "pass") return NextResponse.next();
  if (route.kind === "redirect") {
    return NextResponse.redirect(new URL(route.location, request.url), 308);
  }
  const response = route.rewrite
    ? NextResponse.rewrite(new URL(route.rewrite, request.url))
    : NextResponse.next();
  response.headers.set("Content-Security-Policy", libraryPolicy());
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export const config = {
  // Pages only: never `/_next`, `/api` or files (a dot in the last segment).
  matcher: ["/((?!_next/|api/|.*\\.[^/]*$).*)"],
};
