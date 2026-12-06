/**
 * The join addresses (W10; web library §8.1), apart from the link grammar
 * in `library-join.ts` so the library page can clear a join link's secret
 * without shipping that grammar in a build without sharing. Relative
 * imports only: `proxy.ts` reaches it through `library-route.ts`.
 */
import { LIBRARY_PATH } from "../library/surface";

/** The join address on the sandbox origin (the library at `/library`). */
export const LIBRARY_JOIN_PATH = "/library/join";
/** The join address on the library's own host. */
export const OWN_HOST_JOIN_PATH = "/join";

/** True on either join address. */
export function isJoinPath(pathname: string): boolean {
  return pathname === LIBRARY_JOIN_PATH || pathname === OWN_HOST_JOIN_PATH;
}

/** What {@link takeJoinFragment} touches of `window`. */
export type JoinWindow = {
  location: Pick<Location, "pathname" | "hash" | "search">;
  history: Pick<History, "replaceState">;
};

/**
 * On a join address: reads the fragment with `read` (null in a build
 * without sharing, which reads nothing) and clears it from the address bar
 * and history at once, keeping the query. `clear` does it again (the
 * library page repeats it once Next's router has patched `replaceState`).
 * Null off a join address.
 */
export function takeJoinFragment<Fragment>(
  win: JoinWindow,
  read: ((hash: string) => Fragment) | null,
): { fragment: Fragment | null; clear: () => void } | null {
  const { pathname, hash, search } = win.location;
  if (!isJoinPath(pathname)) return null;
  const fragment = read ? read(hash) : null;
  const base = pathname === OWN_HOST_JOIN_PATH ? "/" : LIBRARY_PATH;
  // `null` state: Next's router adopts the URL (as the `/s/` page does).
  const clear = () => win.history.replaceState(null, "", `${base}${search}`);
  clear();
  return { fragment, clear };
}
