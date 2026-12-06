/**
 * Where a request for a page goes, as far as My documents is concerned
 * (web library §5.5, §7.3, W4). Pure, so `proxy.ts` stays a thin adapter
 * and the rules are unit-tested.
 *
 * - **No `LIBRARY_HOST`** (today, and every dev server): the library is
 *   `/library` on the sandbox origin.
 * - **`LIBRARY_HOST` set** (W-D8, once the owner adds the DNS record and
 *   certificate, D11): that host serves only the library, at `/`; the
 *   sandbox's `/library` redirects there, and the library host sends any
 *   other page back to the sandbox, so no sandbox page (and no analytics)
 *   ever runs on the library's origin.
 */
import { LIBRARY_PATH } from "../library/surface";
import { LIBRARY_JOIN_PATH, OWN_HOST_JOIN_PATH } from "../sharing/join-address";

export type LibraryRoute =
  /** Not the library: leave the request alone. */
  | { kind: "pass" }
  /** The library page, served with the library's CSP. */
  | { kind: "library"; rewrite: string | null }
  /** Somewhere else, permanently. */
  | { kind: "redirect"; location: string };

export type LibraryRouteInput = {
  /** The request's `Host`, without a port for default ports. */
  host: string;
  pathname: string;
  /** `LIBRARY_HOST`, or empty when the library has no origin of its own. */
  libraryHost: string;
  /** The sandbox's public origin (`SITE_URL`). */
  sandboxOrigin: string;
};

export function routeLibrary({
  host,
  pathname,
  libraryHost,
  sandboxOrigin,
}: LibraryRouteInput): LibraryRoute {
  const own = libraryHost !== "";
  if (own && host.toLowerCase() === libraryHost.toLowerCase()) {
    if (pathname === "/" || pathname === OWN_HOST_JOIN_PATH)
      return { kind: "library", rewrite: LIBRARY_PATH };
    if (pathname === LIBRARY_PATH) return { kind: "redirect", location: "/" };
    // Joining a share (W10): a redirect keeps the fragment.
    if (pathname === LIBRARY_JOIN_PATH)
      return { kind: "redirect", location: OWN_HOST_JOIN_PATH };
    return { kind: "redirect", location: `${sandboxOrigin}${pathname}` };
  }
  if (pathname === LIBRARY_JOIN_PATH)
    return own
      ? {
          kind: "redirect",
          location: `https://${libraryHost}${OWN_HOST_JOIN_PATH}`,
        }
      : { kind: "library", rewrite: LIBRARY_PATH };
  if (pathname !== LIBRARY_PATH) return { kind: "pass" };
  if (own) return { kind: "redirect", location: `https://${libraryHost}/` };
  return { kind: "library", rewrite: null };
}
