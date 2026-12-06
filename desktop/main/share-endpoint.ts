/**
 * The one place sharing talks to (#333 review): the sync server that
 * receives share tokens, and the host its links name, as a pair. A link
 * names a host; its token goes to that host's server and nowhere else, so
 * the two are configured together and never mixed:
 *
 * - The known pairs (production) need nothing set. A release build whose
 *   sync server is not one of them has sharing off: links for
 *   `tiny.docs.plus` must never send their tokens elsewhere.
 * - Test builds (and unbundled dev runs, where the test hooks are on) may
 *   pair a local server with a link host through
 *   `TINYDOCY_SHARE_LINK_HOST`; only they may use plain `ws:`.
 *
 * Without a complete pair, Share and Join are off (`shares_off`).
 * Pure: no Electron.
 */
import { normalizeShareHost } from "@/lib/sharing/deep-link";

import { DEFAULT_SHARE_HOST } from "../shared/app-identity";

export type ShareEndpoint = {
  /** The sync server tokens go to (`wss://…`, `ws://` in test builds only). */
  server: string;
  /** The host share links name (`tiny.docs.plus`). */
  linkHost: string;
};

/** Pairs a release build may share through. */
export const KNOWN_SHARE_ENDPOINTS: readonly ShareEndpoint[] = [
  { server: "wss://ws.tiny.docs.plus", linkHost: DEFAULT_SHARE_HOST },
];

/** `scheme://host[:port]` of a sync URL, or null if it isn't one. */
function originOf(raw: string): { protocol: string; origin: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return { protocol: url.protocol, origin: `${url.protocol}//${url.host}` };
}

export function resolveShareEndpoint(
  syncUrl: string,
  options: {
    /** Test builds only: plain `ws:` and a configured pair are allowed. */
    testBuild: boolean;
    /** Test builds only: the link host paired with `syncUrl`. */
    testLinkHost?: string;
  },
): ShareEndpoint | null {
  const sync = originOf(syncUrl);
  if (!sync) return null;
  if (sync.protocol === "ws:" && !options.testBuild) return null;
  const known = KNOWN_SHARE_ENDPOINTS.find(
    (pair) => originOf(pair.server)?.origin === sync.origin,
  );
  if (known) return known;
  if (!options.testBuild || !options.testLinkHost) return null;
  const linkHost = normalizeShareHost(options.testLinkHost);
  return linkHost ? { server: sync.origin, linkHost } : null;
}

/**
 * Whether sharing is on (`TINYDOCY_SHARING`): release builds share by
 * default, through the production pair above, and `TINYDOCY_SHARING=0`
 * turns it off. Test builds and unbundled dev runs (test hooks on) share
 * only with `TINYDOCY_SHARING=1`, so they never reach production unasked.
 * Either way Share and Join stay off without a paired server and link host.
 */
export function sharingOn(
  flag: string | undefined,
  options: { testBuild: boolean },
): boolean {
  const value = flag?.trim();
  if (value === "0") return false;
  if (value === "1") return true;
  return !options.testBuild;
}
