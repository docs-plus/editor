/**
 * The `/_remote/<token>/<src>` route on `app://tinydocy` (OF2 follow-up;
 * UX §5.3 "Remote images blocked"): the only way a remote image reaches
 * the page. The page CSP stays `img-src 'self'`, so an `<img>` pointing at
 * another host never loads; this route fetches from main, and only when
 *
 * - the token is one main gave a window for a document (`remoteImages.get`:
 *   random, per window and document, forgotten when the window's page
 *   resets), the request comes from that window (`isTokenSender`, checked
 *   on the request's web contents in `app-protocol.ts`), and the window
 *   still holds the document; and
 * - that document's "Load Images" consent is on (`doc_view.remote_images`),
 *   or the window loaded this one image (`remoteImages.allowOne`).
 *
 * Anything else is refused before any request is made (403, logged), so
 * opening a document reaches no host until the user says so. The consent
 * is per document: an image added to it later loads without asking.
 *
 * - Only URLs `isFetchableUrl` allows, then only global addresses
 *   (`remote-image-net.ts`, at every redirect).
 * - At most {@link FETCH_LIMITS} fetches at once (a queue behind them),
 *   one per src however many images show it.
 * - The bytes must sniff as one of the four stored image types and pass the
 *   pixel caps (`checkImageBytes`): no SVG, HTML or decompression bomb.
 * - Served with `nosniff`, a resource CSP, `same-origin` CORP and
 *   `no-store`; never written to disk by main.
 *
 * What it doesn't stop: a compromised renderer can grant itself consent and
 * have main GET public `http(s)` URLs, as it could open them with
 * `shell.openLink`. The CSP protects against a document's content, not a
 * compromised page.
 *
 * Electron-free: `app-protocol.ts` passes the registry, storage and
 * fetcher; the unit tests pass fakes.
 */
import { randomBytes } from "node:crypto";

import { parseRemoteImagePath } from "@/lib/assets/remote-image";
import { checkImageBytes } from "@/lib/assets/sniff";

import type { SafeFields } from "./diagnostics";
import { type FetchRules, isFetchableUrl } from "./remote-image-net";

type TokenEntry = { windowId: number; docId: string };

/**
 * Per window: the token for each document it opened, and the single images
 * it loaded with Load (this page only). A window's page reset or close
 * forgets both.
 */
export class RemoteImageGrants {
  private readonly tokens = new Map<string, TokenEntry>();
  private readonly byWindow = new Map<
    number,
    { tokens: Map<string, string>; images: Set<string> }
  >();

  private windowEntry(windowId: number) {
    let entry = this.byWindow.get(windowId);
    if (!entry) {
      entry = { tokens: new Map(), images: new Set() };
      this.byWindow.set(windowId, entry);
    }
    return entry;
  }

  /** The window's token for `docId`, minted on first use. */
  tokenFor(windowId: number, docId: string): string {
    const entry = this.windowEntry(windowId);
    let token = entry.tokens.get(docId);
    if (!token) {
      token = randomBytes(16).toString("hex");
      entry.tokens.set(docId, token);
      this.tokens.set(token, { windowId, docId });
    }
    return token;
  }

  /** Which window and document a token was given for, if it is live. */
  resolve(token: string): TokenEntry | null {
    return this.tokens.get(token) ?? null;
  }

  allow(windowId: number, docId: string, src: string): void {
    this.windowEntry(windowId).images.add(`${docId}\n${src}`);
  }

  has(windowId: number, docId: string, src: string): boolean {
    return this.byWindow.get(windowId)?.images.has(`${docId}\n${src}`) ?? false;
  }

  forgetWindow(windowId: number): void {
    const entry = this.byWindow.get(windowId);
    if (!entry) return;
    for (const token of entry.tokens.values()) this.tokens.delete(token);
    this.byWindow.delete(windowId);
  }
}

/** Fetches at once across the app, per document, and queued per document. */
export const FETCH_LIMITS = {
  global: 6,
  perDocument: 4,
  queuedPerDocument: 200,
};

type Fetch = (src: string) => Promise<Uint8Array | null>;

/**
 * Wraps `fetch` with {@link FETCH_LIMITS}: a request for a src already in
 * flight shares it; past the global or per-document limit it waits its
 * turn; past the per-document queue it fails at once.
 */
export function limitFetches(
  fetch: Fetch,
  limits = FETCH_LIMITS,
): (src: string, docId: string) => Promise<Uint8Array | null> {
  const inFlight = new Map<string, Promise<Uint8Array | null>>();
  const running = new Map<string, number>();
  const waiting: Array<{ docId: string; start: () => void }> = [];
  let active = 0;
  const queued = (docId: string) =>
    waiting.filter((entry) => entry.docId === docId).length;

  const pump = () => {
    for (let i = 0; i < waiting.length && active < limits.global; ) {
      const entry = waiting[i];
      if ((running.get(entry.docId) ?? 0) >= limits.perDocument) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      entry.start();
    }
  };

  return (src, docId) => {
    const shared = inFlight.get(src);
    if (shared) return shared;
    if (queued(docId) >= limits.queuedPerDocument) return Promise.resolve(null);
    const result = new Promise<Uint8Array | null>((resolve) => {
      waiting.push({
        docId,
        start: () => {
          active += 1;
          running.set(docId, (running.get(docId) ?? 0) + 1);
          fetch(src)
            .catch(() => null)
            .then((bytes) => {
              active -= 1;
              const left = (running.get(docId) ?? 1) - 1;
              if (left > 0) running.set(docId, left);
              else running.delete(docId);
              inFlight.delete(src);
              resolve(bytes);
              pump();
            });
        },
      });
    });
    inFlight.set(src, result);
    pump();
    return result;
  };
}

export type RemoteImageRouteDeps = FetchRules & {
  /** Whether `windowId` holds `docId` now (the registry). */
  holds(docId: string, windowId: number): boolean;
  grants: RemoteImageGrants;
  /** The document's stored "Load Images" consent (storage). */
  consent(docId: string): Promise<boolean>;
  /** The image's bytes, or null (refused, failed, too large). */
  fetch(src: string, docId: string): Promise<Uint8Array | null>;
  log?(event: string, fields?: SafeFields): void;
};

export type RemoteImageResult =
  | { ok: true; body: Uint8Array; contentType: string }
  | { ok: false; status: 403 | 404 | 502 };

/** The window a request path's token was given to, if any (sender check). */
export function tokenWindow(
  pathname: string,
  grants: RemoteImageGrants,
): number | null {
  const named = parseRemoteImagePath(pathname);
  return named ? (grants.resolve(named.token)?.windowId ?? null) : null;
}

/** May the page see `src` through `entry` now? Never fetches. */
async function allowed(
  entry: TokenEntry | null,
  src: string,
  deps: RemoteImageRouteDeps,
): Promise<boolean> {
  if (!entry || !deps.holds(entry.docId, entry.windowId)) return false;
  if (deps.grants.has(entry.windowId, entry.docId, src)) return true;
  try {
    return await deps.consent(entry.docId);
  } catch {
    return false;
  }
}

export async function readRemoteImage(
  pathname: string,
  deps: RemoteImageRouteDeps,
): Promise<RemoteImageResult> {
  const named = parseRemoteImagePath(pathname);
  if (!named || !isFetchableUrl(named.src, deps)) {
    deps.log?.("remote_image_404");
    return { ok: false, status: 404 };
  }
  const entry = deps.grants.resolve(named.token);
  if (!(await allowed(entry, named.src, deps)) || !entry) {
    deps.log?.("remote_image_refused");
    return { ok: false, status: 403 };
  }
  const body = await deps.fetch(named.src, entry.docId).catch(() => null);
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
    // Never kept: turning the consent off takes effect at the next draw.
    "cache-control": "no-store",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
  };
}
