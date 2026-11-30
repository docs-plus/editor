/**
 * Main's fetcher for remote images the user loaded (OF2 follow-up;
 * `remote-image-route.ts` decides whether to call it).
 *
 * - Its own in-memory session (no `persist:` partition, no HTTP cache):
 *   no cookie, cache entry or permission is shared with the app's pages or
 *   kept after quit, and the app's `Referer` never goes out.
 * - That session refuses every request `isFetchableImageSrc` refuses,
 *   redirects included, before it is sent.
 * - At most `MAX_ASSET_BYTES` (2 MiB) are read, within 20 s; a larger or
 *   slower image fails as if it were missing.
 */
import { session } from "electron";

import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { isFetchableImageSrc } from "@/lib/assets/remote-image";

const PARTITION = "tinydocy-remote-images";
const TIMEOUT_MS = 20_000;
const ACCEPT = "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1";

async function readCapped(
  body: ReadableStream<Uint8Array>,
  cap: number,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createRemoteImageFetch(options: {
  allowLoopback: boolean;
}): (src: string) => Promise<Uint8Array | null> {
  const ses = session.fromPartition(PARTITION, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !isFetchableImageSrc(details.url, options) }),
  );
  return async (src) => {
    const response = await ses.fetch(src, {
      credentials: "omit",
      headers: { accept: ACCEPT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok || !response.body) return null;
    if (Number(response.headers.get("content-length")) > MAX_ASSET_BYTES) {
      await response.body.cancel().catch(() => undefined);
      return null;
    }
    return readCapped(response.body, MAX_ASSET_BYTES);
  };
}
