/**
 * Remote images on desktop (OF2 follow-up; UX §5.3 "Remote images
 * blocked"): the page never fetches a remote image itself. The desktop CSP
 * keeps `img-src 'self'`, and an image the user loaded is drawn from
 * `app://tinydocy/_remote/<docId>/<src as base64url>`, which main answers
 * only after checking that document's consent (or this window's Load of
 * that one image), then fetching the bytes itself (`remote-image-route.ts`).
 *
 * Shared by the renderer (the path it draws) and main (the path it parses,
 * the URLs it agrees to fetch). Pure: no DOM, no Node.
 */

export const REMOTE_IMAGE_ROUTE = "/_remote/";

/** The longest src main fetches (the `shell.openLink` cap). */
export const MAX_REMOTE_IMAGE_SRC = 4096;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** The longest src in UTF-8 (3 bytes a UTF-16 unit at most), as base64. */
const MAX_ENCODED = Math.ceil((MAX_REMOTE_IMAGE_SRC * 3) / 3) * 4;

function encode(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text))
    binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decode(value: string): string | null {
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The same-origin path the page draws `src` from, for `docId`. */
export function remoteImagePath(docId: string, src: string): string {
  return `${REMOTE_IMAGE_ROUTE}${docId}/${encode(src)}`;
}

/** Whether a request path is under the route at all. */
export function isRemoteImagePath(pathname: string): boolean {
  return pathname === "/_remote" || pathname.startsWith(REMOTE_IMAGE_ROUTE);
}

/** The document and src a request path names, or null when malformed. */
export function parseRemoteImagePath(
  pathname: string,
): { docId: string; src: string } | null {
  if (!pathname.startsWith(REMOTE_IMAGE_ROUTE)) return null;
  const [docId, encoded, ...rest] = pathname
    .slice(REMOTE_IMAGE_ROUTE.length)
    .split("/");
  if (rest.length > 0 || !UUID.test(docId ?? "")) return null;
  if (!encoded || !BASE64URL.test(encoded)) return null;
  if (encoded.length > MAX_ENCODED) return null;
  const src = decode(encoded);
  return src && src.length <= MAX_REMOTE_IMAGE_SRC ? { docId, src } : null;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Loopback, private, link-local, shared, multicast and reserved IPv4. */
function isLocalIpv4(host: string): boolean {
  const match = IPV4.exec(host);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Any IPv6 literal that isn't plainly global: `::`-prefixed forms (loopback,
 * unspecified, IPv4-mapped), unique-local `fc00::/7` and link-local
 * `fe80::/10`.
 */
function isLocalIpv6(host: string): boolean {
  if (!host.startsWith("[")) return false;
  const address = host.slice(1, -1).toLowerCase();
  return (
    address.startsWith(":") ||
    /^f[cd]/.test(address) ||
    /^fe[89ab]/.test(address)
  );
}

/**
 * Whether main may fetch `src` for a document: an `http(s)` URL with no
 * user name or password, a host name, and no loopback, private or
 * link-local address written as a literal (WHATWG parsing has already
 * normalised `0x7f.1`, `2130706433` and friends to dotted IPv4).
 * `allowLoopback` is for the `electron` specs' local image server only.
 */
export function isFetchableImageSrc(
  src: string,
  options: { allowLoopback?: boolean } = {},
): boolean {
  if (src.length > MAX_REMOTE_IMAGE_SRC) return false;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password || !url.hostname) return false;
  const host = url.hostname.toLowerCase();
  const loopback =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    IPV4.exec(host)?.[1] === "127";
  if (loopback) return options.allowLoopback === true;
  return !isLocalIpv4(host) && !isLocalIpv6(host);
}
