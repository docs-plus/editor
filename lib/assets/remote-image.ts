/**
 * Remote images on desktop (OF2 follow-up; UX §5.3 "Remote images
 * blocked"): the page never fetches a remote image itself. The desktop CSP
 * keeps `img-src 'self'`, and an image the user loaded is drawn from
 * `app://tinydocy/_remote/<token>/<src as base64url>`. The token is main's,
 * one per window and document (`remoteImages.get`), never stored; main
 * answers only for the window it gave the token to, after checking that
 * document's consent (or that window's Load of the image), then fetches the
 * bytes itself (`desktop/main/remote-image-route.ts`).
 *
 * Shared by the renderer (the path it draws) and main (the path it parses).
 * Pure: no DOM, no Node. Where main may fetch from is main's rule
 * (`desktop/main/remote-image-net.ts`).
 */

export const REMOTE_IMAGE_ROUTE = "/_remote/";

/** The longest src main fetches (the `shell.openLink` cap). */
export const MAX_REMOTE_IMAGE_SRC = 4096;

const TOKEN = /^[0-9a-f]{32}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/**
 * The longest encoded src: 4,096 UTF-16 units are at most 12,288 UTF-8
 * bytes, which base64 writes in 16,384 characters.
 */
const MAX_ENCODED = 16_384;

/** Whether `value` is a token main hands out (32 lowercase hex digits). */
export const isRemoteImageToken = (value: string) => TOKEN.test(value);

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

/** The same-origin path the page draws `src` from, with main's `token`. */
export function remoteImagePath(token: string, src: string): string {
  return `${REMOTE_IMAGE_ROUTE}${token}/${encode(src)}`;
}

/** Whether a request path (or a src's path) is under the route at all. */
export function isRemoteImagePath(pathname: string): boolean {
  return pathname === "/_remote" || pathname.startsWith(REMOTE_IMAGE_ROUTE);
}

/** The token and src a request path names, or null when malformed. */
export function parseRemoteImagePath(
  pathname: string,
): { token: string; src: string } | null {
  if (!pathname.startsWith(REMOTE_IMAGE_ROUTE)) return null;
  const [token, encoded, ...rest] = pathname
    .slice(REMOTE_IMAGE_ROUTE.length)
    .split("/");
  if (rest.length > 0 || !TOKEN.test(token ?? "")) return null;
  if (!encoded || encoded.length > MAX_ENCODED || !BASE64URL.test(encoded))
    return null;
  const src = decode(encoded);
  return src && src.length <= MAX_REMOTE_IMAGE_SRC ? { token, src } : null;
}
