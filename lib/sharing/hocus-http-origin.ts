/**
 * The Hocus process's HTTP origin from its WebSocket URL
 * (`NEXT_PUBLIC_HOCUS_URL`): the share endpoints (`/api/info`,
 * `/api/shares/…`) live next to the socket (plan §6). `ws:` → `http:`,
 * `wss:` → `https:`; anything else is null. Relative imports only:
 * `next.config.ts` imports it for the `/s/` CSP.
 */
export function hocusHttpOrigin(wsUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(wsUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
  return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`;
}

/**
 * What My documents' CSP adds to `connect-src` (W10): the Hocus socket and
 * the share endpoints beside it, only while `NEXT_PUBLIC_LIBRARY_SHARING`
 * is `1`; nothing otherwise, so the library stays `connect-src 'self'`.
 */
export function librarySharingOrigins(env: {
  NEXT_PUBLIC_LIBRARY_SHARING?: string;
  NEXT_PUBLIC_HOCUS_URL?: string;
}): string[] {
  if (env.NEXT_PUBLIC_LIBRARY_SHARING !== "1") return [];
  const socket = env.NEXT_PUBLIC_HOCUS_URL?.trim() || "ws://127.0.0.1:1234";
  const http = hocusHttpOrigin(socket);
  return http ? [socket, http] : [];
}
