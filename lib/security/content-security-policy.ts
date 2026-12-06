import { GA_CONNECT_HOSTS, GA_SCRIPT_HOSTS } from "../analytics-config";

/**
 * Player iframes rendered by @docs.plus/extension-hypermultimedia. Exact
 * hosts only: a pasted URL that maps elsewhere never reaches a frame.
 */
export const MEDIA_FRAME_HOSTS = [
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://www.loom.com",
  "https://w.soundcloud.com",
  "https://open.spotify.com",
  "https://platform.twitter.com",
  "https://syndication.twitter.com",
];

/** X post embeds: oEmbed lookup plus X's widgets script. */
export const X_OEMBED_HOST = "https://publish.x.com";
export const X_WIDGET_SCRIPT_HOSTS = [
  "https://platform.twitter.com",
  "https://cdn.syndication.twimg.com",
];

interface ContentSecurityPolicyOptions {
  nodeEnv: string | undefined;
  /** Collaboration WebSocket origin (NEXT_PUBLIC_HOCUS_URL). */
  hocusUrl: string;
  /** Adds the GA4 hosts only when analytics is configured. */
  gaMeasurementId: string | null;
  /** More `connect-src` origins (the `/s/` view's Hocus HTTP origin, P4.3). */
  connectOrigins?: readonly string[];
}

/**
 * Builds the CSP header. Imported by next.config.ts, so it uses relative
 * imports only (the config loader does not resolve the `@/` alias).
 */
export function buildContentSecurityPolicy({
  nodeEnv,
  hocusUrl,
  gaMeasurementId,
  connectOrigins = [],
}: ContentSecurityPolicyOptions): string {
  const scriptSources = [
    "'self'",
    // Do not switch to nonces while the service worker stores HTML: a stored
    // page would replay its nonce.
    "'unsafe-inline'",
    ...(nodeEnv === "development" ? ["'unsafe-eval'"] : []),
    ...X_WIDGET_SCRIPT_HOSTS,
    ...(gaMeasurementId ? GA_SCRIPT_HOSTS : []),
  ];
  const connectSources = [
    "'self'",
    hocusUrl,
    X_OEMBED_HOST,
    ...connectOrigins,
    ...(gaMeasurementId ? GA_CONNECT_HOSTS : []),
  ];

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    `frame-src ${MEDIA_FRAME_HOSTS.join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

interface LibraryContentSecurityPolicyOptions {
  nodeEnv: string | undefined;
  /**
   * `'sha256-…'` sources for every inline script on the prerendered
   * library page, computed from the built HTML (`scripts/library-csp.ts`).
   * Null when unknown. A dev server then allows inline scripts; a
   * production server allows `'self'` only (the page won't start, which is
   * safer than running any inline script) and `proxy.ts` logs it.
   */
  scriptHashes: readonly string[] | null;
  /**
   * Sharing from My documents (W10): the Hocus socket and its HTTP origin
   * (the share endpoints), and nothing else. Empty while it is off.
   */
  connectOrigins?: readonly string[];
}

/**
 * My documents' CSP (web library §5.5, W-D8): no third-party script host,
 * no GA, no X widgets (X posts render as link cards), and no socket but
 * the Hocus one while sharing is on (W10). Any
 * script on this origin could read every document, so inline scripts are
 * allowed by hash only. Hashes, unlike nonces, keep working for the copy
 * the service worker stores.
 */
export function buildLibraryContentSecurityPolicy({
  nodeEnv,
  scriptHashes,
  connectOrigins = [],
}: LibraryContentSecurityPolicyOptions): string {
  const development = nodeEnv === "development";
  const scriptSources = [
    "'self'",
    ...(development
      ? ["'unsafe-inline'", "'unsafe-eval'"]
      : (scriptHashes ?? []).map((hash) => `'${hash}'`)),
  ];
  const frameHosts = MEDIA_FRAME_HOSTS.filter(
    (host) =>
      !X_WIDGET_SCRIPT_HOSTS.includes(host) && !host.includes("twitter"),
  );
  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    // Development needs the dev server's own socket (HMR) on another port.
    `connect-src ${["'self'", ...connectOrigins].join(" ")}${development ? " ws: http://localhost:*" : ""}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    `frame-src ${frameHosts.join(" ")}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
