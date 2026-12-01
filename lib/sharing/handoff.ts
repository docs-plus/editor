/**
 * The `/s/[id]` handoff page's rules (P4.3; plan §5.4 "Joining from a
 * link", details §8.2 "Handoff page", phones design PT-D9). Pure, so the
 * page stays a thin view over them.
 *
 * - The page does nothing until the reader clicks: no request, no socket,
 *   no title (mail link scanners and chat link previews run scripts).
 * - It reads the secret from the fragment once, keeps it in memory only
 *   (never `sessionStorage`: reopen-closed-tab and duplicated tabs would
 *   restore it, and the origin is the public sandbox's) and strips it from
 *   the address bar and history with `history.replaceState`.
 * - Open in app is hidden on iOS, iPadOS and Android (no desktop app
 *   there); Copy link is offered on iOS outside the Home Screen app, where
 *   Safari can't hand the link to the installed web app.
 */
import { formatShareDeepLink } from "./deep-link";
import {
  formatLinkFragment,
  type LinkFragment,
  type LinkRole,
  parseLinkFragment,
} from "./link";

/** The generic preview: never the title, never edit or view (details §8.2). */
export const SHARE_PREVIEW_TITLE = "A live document on TinyDocy";
export const SHARE_PREVIEW_DESCRIPTION =
  "Someone shared a live document with you. Open the link to see it.";

/** The `/s/` header copy (plan §5.5 "Web copy"). */
export const SHARE_HEADER_COPY = {
  live: "Live document",
  edit: "Anyone with the link can edit",
  view: "View only",
} as const;

/** What a navigator tells us; read once on the client. */
export type HandoffPlatform = {
  userAgent: string;
  /** `navigator.maxTouchPoints`: iPadOS reports a Mac user agent. */
  maxTouchPoints: number;
  /** Running as the installed Home Screen app (`display-mode: standalone`). */
  standalone: boolean;
};

export type HandoffActions = {
  openInApp: boolean;
  copyLink: boolean;
};

const IOS = /\b(iPhone|iPad|iPod)\b/;
const ANDROID = /\bAndroid\b/;

export function isIos({ userAgent, maxTouchPoints }: HandoffPlatform): boolean {
  return (
    IOS.test(userAgent) ||
    (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)
  );
}

/** Which actions the handoff page offers beside Continue in browser. */
export function handoffActions(platform: HandoffPlatform): HandoffActions {
  const ios = isIos(platform);
  const mobile = ios || ANDROID.test(platform.userAgent);
  return { openInApp: !mobile, copyLink: ios && !platform.standalone };
}

export type HandoffLink =
  | { kind: "join"; shareId: string; role: LinkRole; secret: string }
  | { kind: Exclude<LinkFragment["kind"], LinkRole> };

/** Reads `location.hash` for share `shareId` (already validated by the route). */
export function readHandoffLink(shareId: string, hash: string): HandoffLink {
  const parsed = parseLinkFragment(hash);
  if (parsed.kind === "edit" || parsed.kind === "view") {
    return { kind: "join", shareId, role: parsed.kind, secret: parsed.secret };
  }
  return { kind: parsed.kind };
}

/** The address bar after the strip: the same path, no fragment. */
export function strippedUrl(href: string): string {
  const url = new URL(href);
  url.hash = "";
  return `${url.pathname}${url.search}`;
}

/** The link Copy link writes (the one the reader was sent). */
export function shareLinkFor(
  origin: string,
  link: Extract<HandoffLink, { kind: "join" }>,
): string {
  return `${origin}/s/${link.shareId}#${formatLinkFragment(link.role, link.secret)}`;
}

/** The deep link Open in app navigates to (seam S5b). `host` is `location.host`. */
export function deepLinkFor(
  host: string,
  link: Extract<HandoffLink, { kind: "join" }>,
): string {
  return formatShareDeepLink({
    server: host,
    shareId: link.shareId,
    role: link.role,
    secret: link.secret,
  });
}
