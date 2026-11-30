/**
 * The `/_remote/<docId>/<src>` route on `app://tinydocy` (OF2 follow-up;
 * UX §5.3 "Remote images blocked"): the only way a remote image reaches
 * the page. The page CSP stays `img-src 'self'`, so an `<img>` pointing at
 * another host never loads; this route fetches from main, and only when
 *
 * - a window holds `docId` (an open document), and
 * - that document's "Load Images" consent is on (`doc_view.remote_images`),
 *   or the holding window loaded this one image (`remoteImages.allowOne`).
 *
 * Anything else is refused before any request is made (403, logged), so
 * opening a document reaches no host until the user says so.
 *
 * - Only `isFetchableImageSrc` URLs: `http(s)`, no credentials, no
 *   loopback or private address literal (the fetch session's own request
 *   filter applies the same rule to every redirect, `remote-image-fetch.ts`).
 * - The bytes must sniff as one of the four stored image types and pass the
 *   pixel caps (`checkImageBytes`): no SVG, HTML or decompression bomb.
 * - Served with `nosniff`, a resource CSP, `same-origin` CORP and private
 *   caching; never written to disk by main.
 *
 * Electron-free: `app-protocol.ts` passes the registry, storage and
 * fetcher; the unit tests pass fakes.
 */

import {
  isFetchableImageSrc,
  parseRemoteImagePath,
} from "@/lib/assets/remote-image";
import { checkImageBytes } from "@/lib/assets/sniff";

import type { SafeFields } from "./diagnostics";

/**
 * The single images each window loaded with Load (one image, this
 * session): forgotten when the window's page resets or the window closes.
 */
export class RemoteImageGrants {
  private readonly byWindow = new Map<number, Set<string>>();

  allow(windowId: number, docId: string, src: string): void {
    let grants = this.byWindow.get(windowId);
    if (!grants) {
      grants = new Set();
      this.byWindow.set(windowId, grants);
    }
    grants.add(`${docId}\n${src}`);
  }

  has(windowId: number, docId: string, src: string): boolean {
    return this.byWindow.get(windowId)?.has(`${docId}\n${src}`) ?? false;
  }

  forgetWindow(windowId: number): void {
    this.byWindow.delete(windowId);
  }
}

export type RemoteImageRouteDeps = {
  /** The window that holds `docId`, if one does (the registry). */
  holder(docId: string): number | undefined;
  grants: RemoteImageGrants;
  /** The document's stored "Load Images" consent (storage). */
  consent(docId: string): Promise<boolean>;
  /** The image's bytes, or null (refused, failed, too large). */
  fetch(src: string): Promise<Uint8Array | null>;
  /** The `electron` specs' local image server (test builds only). */
  allowLoopback?: boolean;
  log?(event: string, fields?: SafeFields): void;
};

export type RemoteImageResult =
  | { ok: true; body: Uint8Array; contentType: string }
  | { ok: false; status: 403 | 404 | 502 };

/** May the page see `src` for `docId` now? Never fetches. */
async function allowed(
  docId: string,
  src: string,
  deps: RemoteImageRouteDeps,
): Promise<boolean> {
  const holder = deps.holder(docId);
  if (holder === undefined) return false;
  if (deps.grants.has(holder, docId, src)) return true;
  try {
    return await deps.consent(docId);
  } catch {
    return false;
  }
}

export async function readRemoteImage(
  pathname: string,
  deps: RemoteImageRouteDeps,
): Promise<RemoteImageResult> {
  const named = parseRemoteImagePath(pathname);
  if (
    !named ||
    !isFetchableImageSrc(named.src, { allowLoopback: deps.allowLoopback })
  ) {
    deps.log?.("remote_image_404");
    return { ok: false, status: 404 };
  }
  if (!(await allowed(named.docId, named.src, deps))) {
    deps.log?.("remote_image_refused");
    return { ok: false, status: 403 };
  }
  const body = await deps.fetch(named.src).catch(() => null);
  const check = body ? checkImageBytes(body) : null;
  if (!body || !check?.ok) {
    deps.log?.("remote_image_failed", {
      reason: check && !check.ok ? check.reason : "fetch",
    });
    return { ok: false, status: 502 };
  }
  deps.log?.("remote_image_loaded");
  return { ok: true, body, contentType: check.mime };
}

/** Response headers for a served remote image, besides the resource CSP. */
export function remoteImageHeaders(
  contentType: string,
): Record<string, string> {
  return {
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=3600",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
  };
}
