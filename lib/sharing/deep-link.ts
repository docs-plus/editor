/**
 * The desktop share deep link (seam S5b; storage research §3.2, sharing
 * details §3.3):
 *
 *     tinydocy://open?server=<host>&id=<share_id>#<fragment>
 *
 * The `/s/` handoff page (P4.3) writes it with {@link formatShareDeepLink};
 * desktop main (P4.5) reads it with {@link parseShareDeepLink}. The server
 * is part of the link from v1 on, so a link from a self-hosted server (T3)
 * is never opened against the default one: a v1 build accepts only its
 * default host and answers anything else with "TinyDocy can't open links
 * from other servers yet".
 *
 * - `server` is a host with an optional port (`docs.example.com:8443`), in
 *   the form a URL's `host` takes: lowercase, no scheme, path or user info.
 *   A default port is refused, not dropped (`tiny.docs.plus:443` is not a
 *   link), so the `/s/` page must write `location.host` as is (it never
 *   carries `:443`) and never add a port of its own.
 * - `id` is a server-minted share id (a lowercase UUID v4).
 * - The fragment is the share link's own (S1b, `lib/sharing/link.ts`).
 * - Other query keys are ignored, so a later build can add hints; a
 *   repeated `server` or `id` refuses the link.
 *
 * Pure and browser-safe.
 */
import { formatLinkFragment, type LinkRole, parseLinkFragment } from "./link";
import { isShareId } from "./share-name";

/**
 * The app's URL scheme. `desktop/shared/app-identity.ts` owns it as
 * `DEEP_LINK_SCHEME`; `lib` may not import a value from `desktop/**`
 * (architecture §3.3), so a test keeps the two equal.
 */
export const SHARE_DEEP_LINK_SCHEME = "tinydocy";

/** Longer links are refused unread (the argv filter's own cap). */
export const MAX_SHARE_DEEP_LINK_LENGTH = 4096;
const MAX_HOST_LENGTH = 260;

export type ShareDeepLink =
  | {
      kind: "join";
      server: string;
      shareId: string;
      role: LinkRole;
      secret: string;
    }
  /** A well-formed link to a server this build won't use. */
  | { kind: "other_server"; server: string }
  /** The default server, but a fragment from a newer TinyDocy. */
  | { kind: "newer"; server: string; shareId: string }
  /** The default server, but the fragment is truncated, mangled or gone. */
  | { kind: "incomplete"; server: string; shareId: string };

/** Copy for the refusal only a deep link can produce (roadmap S5b). */
export const OTHER_SERVER_COPY =
  "TinyDocy can't open links from other servers yet.";

const OPEN_LINK = new RegExp(
  `^${SHARE_DEEP_LINK_SCHEME}://open/?\\?([^#]*)(?:#(.*))?$`,
  "is",
);

/**
 * A host as `URL#host` writes it (lowercase, punycode, no default port),
 * or null. Anything with a scheme, path, query or user info is refused.
 */
export function normalizeShareHost(value: string): string | null {
  if (value.length === 0 || value.length > MAX_HOST_LENGTH) return null;
  if (!/^[A-Za-z0-9.\-:[\]]+$/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(`https://${value}`);
  } catch {
    return null;
  }
  const host = value.toLowerCase();
  if (url.host !== host || url.pathname !== "/" || url.username) return null;
  return host;
}

function single(params: URLSearchParams, key: string): string | null {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : null;
}

/**
 * Reads a share deep link. `null` is a refusal (not this grammar, a bad
 * host or share id): the argv filter counts it and says nothing. Never
 * throws.
 */
export function parseShareDeepLink(
  link: unknown,
  options: { defaultHost: string },
): ShareDeepLink | null {
  if (typeof link !== "string") return null;
  if (link.length > MAX_SHARE_DEEP_LINK_LENGTH || link.includes("\0")) {
    return null;
  }
  const match = OPEN_LINK.exec(link);
  if (!match) return null;
  const [, query, fragment = ""] = match;

  const params = new URLSearchParams(query);
  const rawServer = single(params, "server");
  const rawId = single(params, "id");
  if (rawServer === null || rawId === null) return null;
  const server = normalizeShareHost(rawServer);
  const shareId = rawId.toLowerCase();
  if (server === null || !isShareId(shareId)) return null;

  if (server !== normalizeShareHost(options.defaultHost)) {
    return { kind: "other_server", server };
  }
  const parsed = parseLinkFragment(fragment);
  switch (parsed.kind) {
    case "edit":
    case "view":
      return {
        kind: "join",
        server,
        shareId,
        role: parsed.kind,
        secret: parsed.secret,
      };
    case "newer":
      return { kind: "newer", server, shareId };
    default:
      return { kind: "incomplete", server, shareId };
  }
}

/** The deep link the handoff page's "Open in TinyDocy" navigates to. */
export function formatShareDeepLink(link: {
  server: string;
  shareId: string;
  role: LinkRole;
  secret: string;
}): string {
  const server = normalizeShareHost(link.server);
  if (server === null) throw new Error("Not a share server host");
  if (!isShareId(link.shareId)) throw new Error("Not a share id");
  const query = new URLSearchParams({ server, id: link.shareId });
  return `${SHARE_DEEP_LINK_SCHEME}://open?${query}#${formatLinkFragment(link.role, link.secret)}`;
}
