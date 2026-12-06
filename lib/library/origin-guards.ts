/**
 * Build-time guards for My documents on the sandbox's origin (web library
 * W-D8, Q1). There the sandbox's `'unsafe-inline'`, X widgets and GA could
 * read every library document, and with sharing on also every share
 * secret: enough to stop, reset or keep editing every share, or to plant a
 * share on a Local document (W10 review). A production build with either
 * flag on needs `LIBRARY_HOST` (the library's own origin) or that flag's
 * explicit override. Sharing also needs `NEXT_PUBLIC_HOCUS_URL`: a
 * production build shares only through the build's sync server, and its
 * CSP would otherwise allow the local default. Pure, with no imports:
 * `next.config.ts` imports it.
 */

export type LibraryOriginEnv = {
  NEXT_PUBLIC_LIBRARY?: string;
  NEXT_PUBLIC_LIBRARY_SHARING?: string;
  LIBRARY_HOST?: string;
  LIBRARY_ALLOW_SHARED_ORIGIN?: string;
  LIBRARY_SHARING_ALLOW_SHARED_ORIGIN?: string;
  NEXT_PUBLIC_HOCUS_URL?: string;
};

/** A `ws:` or `wss:` URL. */
function isSocketUrl(value: string | undefined): boolean {
  try {
    const { protocol } = new URL(value?.trim() ?? "");
    return protocol === "ws:" || protocol === "wss:";
  } catch {
    return false;
  }
}

/** Why a production build may not ship this env, or null when it may. */
export function libraryOriginProblem(env: LibraryOriginEnv): string | null {
  const sharing = env.NEXT_PUBLIC_LIBRARY_SHARING?.trim() === "1";
  if (sharing && !isSocketUrl(env.NEXT_PUBLIC_HOCUS_URL))
    return "NEXT_PUBLIC_LIBRARY_SHARING=1 needs NEXT_PUBLIC_HOCUS_URL (the build's ws:// or wss:// sync server) in a production build.";
  if (env.LIBRARY_HOST?.trim()) return null;
  if (
    env.NEXT_PUBLIC_LIBRARY?.trim() === "1" &&
    env.LIBRARY_ALLOW_SHARED_ORIGIN !== "1"
  )
    return "NEXT_PUBLIC_LIBRARY=1 needs LIBRARY_HOST (the library's own origin) in a production build, or LIBRARY_ALLOW_SHARED_ORIGIN=1 to serve it on this site's origin (web library W-D8).";
  if (sharing && env.LIBRARY_SHARING_ALLOW_SHARED_ORIGIN !== "1")
    return "NEXT_PUBLIC_LIBRARY_SHARING=1 needs LIBRARY_HOST (the library's own origin) in a production build: on the sandbox's origin a sandbox script could read every share secret. To accept that risk, set LIBRARY_SHARING_ALLOW_SHARED_ORIGIN=1 as well.";
  return null;
}
