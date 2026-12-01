/**
 * What a person can paste into Open Link… or open from outside (P4.5;
 * plan §5.4 "In the app"): a share link `https://<host>/s/<id>#e=…` or the
 * desktop deep link `tinydocy://open?server=…&id=…#…` (S5b). Both go
 * through the shared parsers (`lib/sharing/link.ts`,
 * `lib/sharing/deep-link.ts`); a link from another server, a newer build
 * or a truncated one is refused with its own words, never opened.
 *
 * Pure: no Electron, no network.
 */
import {
  OTHER_SERVER_COPY,
  parseShareDeepLink,
  type ShareDeepLink,
} from "@/lib/sharing/deep-link";
import { LINK_PROBLEM_COPY, parseLinkFragment } from "@/lib/sharing/link";
import { isShareId } from "@/lib/sharing/share-name";

/** Longer text is not a link (the deep link's own cap). */
const MAX_PASTE = 4096;

export type JoinTarget =
  | { kind: "join"; shareId: string; role: "edit" | "view"; secret: string }
  | { kind: "refused"; message: string };

const NOT_A_LINK =
  "That isn't a TinyDocy link. Copy the whole link you were sent.";

/** A deep link's verdict as a join target. */
export function fromDeepLink(link: ShareDeepLink): JoinTarget {
  switch (link.kind) {
    case "join":
      return {
        kind: "join",
        shareId: link.shareId,
        role: link.role,
        secret: link.secret,
      };
    case "other_server":
      return { kind: "refused", message: OTHER_SERVER_COPY };
    case "newer":
      return { kind: "refused", message: LINK_PROBLEM_COPY.newer };
    case "incomplete":
      return { kind: "refused", message: LINK_PROBLEM_COPY.incomplete };
  }
}

/** Reads a pasted share link or deep link. */
export function parseJoinText(text: unknown, defaultHost: string): JoinTarget {
  if (typeof text !== "string") return { kind: "refused", message: NOT_A_LINK };
  const value = text.trim();
  if (value.length === 0 || value.length > MAX_PASTE)
    return { kind: "refused", message: NOT_A_LINK };
  if (value.toLowerCase().startsWith("tinydocy:")) {
    const link = parseShareDeepLink(value, { defaultHost });
    return link ? fromDeepLink(link) : { kind: "refused", message: NOT_A_LINK };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { kind: "refused", message: NOT_A_LINK };
  }
  const match = /^\/s\/([^/]+)$/.exec(url.pathname);
  if (url.protocol !== "https:" || !match || !isShareId(match[1] ?? ""))
    return { kind: "refused", message: NOT_A_LINK };
  if (url.host !== defaultHost)
    return { kind: "refused", message: OTHER_SERVER_COPY };
  const fragment = parseLinkFragment(url.hash.replace(/^#/, ""));
  if (fragment.kind === "edit" || fragment.kind === "view")
    return {
      kind: "join",
      shareId: match[1] as string,
      role: fragment.kind,
      secret: fragment.secret,
    };
  return { kind: "refused", message: LINK_PROBLEM_COPY[fragment.kind] };
}
