/**
 * The `/_asset/<hex>` route on `app://tinydocy` (image store spec §3.2,
 * P2.6b): serves a stored image straight from `<library>/assets/<ab>/<hex>`,
 * without the worker. Assets ride the app origin, so the page CSP's
 * `img-src 'self'` covers them: no `blob:`, no new scheme or host.
 *
 * - Only `^/_asset/[0-9a-f]{64}$` matches; anything else under `/_asset`
 *   is a 404, so a path can't leave the folder (`..`, `%2e%2e` and
 *   `..%2f` never match the pattern).
 * - Never through a symlink (`safeFileCheck`, SEC-009).
 * - `Content-Type` comes from the magic bytes, one of the four stored
 *   types; anything else is a 404. `nosniff`, a resource CSP, and
 *   `private, immutable` caching (content-addressed bytes never change).
 *
 * Electron-free: `app-protocol.ts` passes `assetFilesIn(<assets>)`, and the
 * unit fuzz drives it over a temp folder.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { sniffImageType } from "@/lib/assets/sniff";

import { safeFileCheck } from "./safe-file";

export const ASSET_ROUTE_PREFIX = "/_asset/";

const ROUTE = /^\/_asset\/([0-9a-f]{64})$/;

/** The digest a request path names, or null (not the route, or malformed). */
export function assetHexOf(pathname: string): string | null {
  return ROUTE.exec(pathname)?.[1] ?? null;
}

/** Whether a path is under the route at all (so the export never serves it). */
export function isAssetPath(pathname: string): boolean {
  return pathname === "/_asset" || pathname.startsWith(ASSET_ROUTE_PREFIX);
}

export type AssetFiles = {
  /** The bytes of a regular, non-linked file under the assets root, or null. */
  read(rel: string): Promise<Uint8Array | null>;
};

/**
 * The assets folder as `AssetFiles`: `safeFileCheck`'s containment check
 * (no link anywhere on the path, real path under the root), then ONE
 * handle that is `fstat`ed and read, so the file checked is the file
 * served. `O_NOFOLLOW` (where the OS has it) covers only the last path
 * component, which is why the parents rely on `safeFileCheck`. At most the
 * `fstat` size is read, so a file growing meanwhile can't overrun the cap.
 */
export function assetFilesIn(root: string): AssetFiles {
  const contained = safeFileCheck(root);
  return {
    async read(rel) {
      if (!contained(rel)) return null;
      let handle: Awaited<ReturnType<typeof open>> | null = null;
      try {
        handle = await open(
          join(root, rel),
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
        );
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) return null;
        const body = new Uint8Array(stat.size);
        let read = 0;
        while (read < body.byteLength) {
          const { bytesRead } = await handle.read(
            body,
            read,
            body.byteLength - read,
            read,
          );
          if (bytesRead === 0) return null; // shrank meanwhile
          read += bytesRead;
        }
        return body;
      } catch {
        return null;
      } finally {
        await handle?.close().catch(() => undefined);
      }
    },
  };
}

export const ASSET_CACHE_CONTROL = "private, max-age=31536000, immutable";

/**
 * The response headers for one image, besides the resource CSP the
 * caller adds (it lives with the page CSP in `csp.ts`).
 */
export function assetHeaders(contentType: string): Record<string, string> {
  return {
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    "cache-control": ASSET_CACHE_CONTROL,
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

/**
 * The bytes and type for `pathname`, or null for a 404 (not the route, no
 * such file, a link, or bytes that aren't one of the four types).
 */
export async function readAssetResponse(
  pathname: string,
  files: AssetFiles,
): Promise<{ body: Uint8Array; contentType: string } | null> {
  const hex = assetHexOf(pathname);
  if (!hex) return null;
  const body = await files.read(`${hex.slice(0, 2)}/${hex}`);
  if (!body) return null;
  const contentType = sniffImageType(body);
  return contentType ? { body, contentType } : null;
}
