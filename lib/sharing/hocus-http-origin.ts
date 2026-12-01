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
