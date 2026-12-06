/**
 * Joining a share into My documents (W10; web library §8.1): the `/s/`
 * handoff page sends the reader to the library's join address with the
 * share in the fragment, `#id=<share id>&e=<secret>` (or `v=` for a view
 * link). The secret part is the S1b grammar (`lib/sharing/link.ts`), so
 * every client reads it the same way; `id` is the share, which the `/s/`
 * path carries elsewhere.
 *
 * - **Where:** `/library/join` while the library is at `/library`, and
 *   `/join` on the library's own host (`LIBRARY_HOST`, W-D8), where
 *   `/library/join` redirects (a redirect keeps the fragment). `proxy.ts`
 *   serves both as the library page.
 * - The fragment never reaches a server, and the library page clears it
 *   from the address bar and history as soon as it reads it.
 *
 * Pure and browser-safe.
 */
import { LIBRARY_JOIN_PATH } from "./join-address";
import {
  formatLinkFragment,
  type LinkProblem,
  type LinkRole,
  parseLinkFragment,
} from "./link";
import { isShareId } from "./share-name";

export {
  isJoinPath,
  LIBRARY_JOIN_PATH,
  OWN_HOST_JOIN_PATH,
  takeJoinFragment,
} from "./join-address";

export type JoinTarget = { shareId: string; role: LinkRole; secret: string };

export type JoinFragment =
  | { kind: "join"; link: JoinTarget }
  | { kind: LinkProblem };

/** `id=<share id>&e=<secret>`: the fragment, without `#`. */
export function formatJoinFragment(link: JoinTarget): string {
  if (!isShareId(link.shareId)) throw new Error("Not a share id");
  return `id=${link.shareId}&${formatLinkFragment(link.role, link.secret)}`;
}

/** The share id in a fragment's `id` pair, or null. */
function shareIdOf(fragment: string): string | null {
  const ids = fragment
    .split("&")
    .filter((pair) => pair.startsWith("id="))
    .map((pair) => pair.slice(3));
  return ids.length === 1 && isShareId(ids[0]) ? ids[0] : null;
}

/** Reads a join fragment (`location.hash`). */
export function readJoinFragment(hash: unknown): JoinFragment {
  const parsed = parseLinkFragment(hash);
  if (parsed.kind !== "edit" && parsed.kind !== "view")
    return { kind: parsed.kind };
  const fragment = String(hash).trim().replace(/^#/, "");
  const shareId = shareIdOf(fragment);
  if (!shareId) return { kind: "incomplete" };
  return {
    kind: "join",
    link: { shareId, role: parsed.kind, secret: parsed.secret },
  };
}

/**
 * The library's join URL for a share, from the `/s/` page: `/library/join`
 * on the library's origin (`libraryOrigin()`); on its own host that
 * redirects to `/join`, keeping the fragment.
 */
export function libraryJoinUrl(
  link: JoinTarget,
  libraryOrigin: string,
): string {
  return `${libraryOrigin}${LIBRARY_JOIN_PATH}#${formatJoinFragment(link)}`;
}
