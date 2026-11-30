/**
 * The `app://tinydocy` protocol handler (D-A11; architecture §3.1): serves
 * the static export from `<appPath>/renderer` with the path rules in
 * `desktop/shared/export-paths.ts` (traversal, unknown types and the
 * Windows segment layout are refused there). Every HTML response carries
 * the desktop CSP with that page's inline-script hashes; every other
 * response, a 404 included, carries a minimal one (SEC-008). Nothing is
 * served through a symlink (SEC-009, `safe-file.ts`). Stored images are
 * served at `/_asset/<hex>` from the library's `assets/` folder
 * (`asset-route.ts`, P2.6b). Remote images the user loaded are served at
 * `/_remote/<token>/<src>` (`remote-image-route.ts`, OF2 follow-up), and
 * refused (403) before any fetch while that document has no consent.
 */

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { protocol, session } from "electron";

import { isRemoteImagePath } from "@/lib/assets/remote-image";

import { APP_HOST, APP_ORIGIN, APP_SCHEME } from "../shared/app-identity";
import { resolveExportFile } from "../shared/export-paths";
import {
  assetFilesIn,
  assetHeaders,
  isAssetPath,
  readAssetResponse,
} from "./asset-route";
import { buildDesktopCsp, buildResourceCsp, hashInline } from "./csp";
import { diagnostics } from "./diagnostics";
import {
  type RemoteImageRouteDeps,
  readRemoteImage,
  remoteImageHeaders,
  tokenWindow,
} from "./remote-image-route";
import { safeFileCheck } from "./safe-file";

/** Must run before `app` is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
}

export type AppProtocolOptions = {
  rendererDir: string;
  /** The image store's folder (`<library>/assets`), served at `/_asset/<hex>`. */
  assetsDir: string;
  syncUrl: string;
  runtimeStyleHashes: readonly string[];
  /** Remote images the user loaded (`/_remote/…`); absent: always 404. */
  remoteImages?: RemoteImageRouteDeps & {
    /** The app window whose page a web contents is, if any. */
    windowOf(webContentsId: number): number | null;
  };
};

/**
 * Remote images answer only the window their token was given to: the
 * protocol handler can't see who asked, so the request is checked here,
 * on its web contents, before it reaches the handler.
 */
function installRemoteImageSenderCheck(
  remote: NonNullable<AppProtocolOptions["remoteImages"]>,
): void {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: [`${APP_ORIGIN}/_remote/*`] },
    (details, callback) => {
      let owner: number | null = null;
      try {
        owner = tokenWindow(new URL(details.url).pathname, remote.grants);
      } catch {
        owner = null;
      }
      const sender =
        details.webContentsId === undefined
          ? null
          : remote.windowOf(details.webContentsId);
      const ok = owner !== null && owner === sender;
      if (!ok) remote.log?.("remote_image_sender_refused");
      callback({ cancel: !ok });
    },
  );
}

const COMMON_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

const PLAIN_TEXT = "text/plain; charset=utf-8";

function notFound(status = 404): Response {
  return new Response("Not found", {
    status,
    headers: {
      "content-type": PLAIN_TEXT,
      "content-security-policy": buildResourceCsp(PLAIN_TEXT),
      ...COMMON_HEADERS,
    },
  });
}

export function installAppProtocol(options: AppProtocolOptions): void {
  const cspByFile = new Map<string, string>();
  const isFile = safeFileCheck(options.rendererDir);
  const assetFiles = assetFilesIn(options.assetsDir);
  if (options.remoteImages) installRemoteImageSenderCheck(options.remoteImages);

  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== APP_HOST || request.method !== "GET") return notFound();
      if (isAssetPath(url.pathname)) {
        const asset = await readAssetResponse(url.pathname, assetFiles);
        if (!asset) {
          diagnostics.log("asset_404");
          return notFound();
        }
        return new Response(asset.body as Uint8Array<ArrayBuffer>, {
          headers: {
            ...assetHeaders(asset.contentType),
            "content-security-policy": buildResourceCsp(asset.contentType),
          },
        });
      }
      if (isRemoteImagePath(url.pathname)) {
        if (!options.remoteImages) return notFound();
        const image = await readRemoteImage(url.pathname, options.remoteImages);
        if (!image.ok) return notFound(image.status);
        return new Response(image.body as Uint8Array<ArrayBuffer>, {
          headers: {
            ...remoteImageHeaders(image.contentType),
            "content-security-policy": buildResourceCsp(image.contentType),
          },
        });
      }
      const found = resolveExportFile(url.pathname, isFile);
      if (!found) {
        diagnostics.log("protocol_404");
        return notFound();
      }
      const path = join(options.rendererDir, found.file);
      const body = await readFile(path);
      const headers: Record<string, string> = {
        "content-type": found.contentType,
        ...COMMON_HEADERS,
      };
      if (found.contentType.startsWith("text/html")) {
        let csp = cspByFile.get(found.file);
        if (!csp) {
          csp = buildDesktopCsp({
            syncUrl: options.syncUrl,
            hashes: hashInline(body.toString("utf8")),
            runtimeStyleHashes: options.runtimeStyleHashes,
          });
          cspByFile.set(found.file, csp);
        }
        headers["content-security-policy"] = csp;
        diagnostics.log("protocol_html");
      } else {
        headers["content-security-policy"] = buildResourceCsp(
          found.contentType,
        );
      }
      return new Response(body, { headers });
    } catch {
      diagnostics.log("protocol_error");
      return notFound();
    }
  });
}

/** For the D-A12 check: the export's entry page exists. */
export async function rendererHasIndex(rendererDir: string): Promise<boolean> {
  try {
    return (await stat(join(rendererDir, "index.html"))).isFile();
  } catch {
    return false;
  }
}
