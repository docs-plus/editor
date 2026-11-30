/**
 * The update feed's build-time values (P3.3; `desktop/build/build.ts`).
 *
 * - `TINYDOCY_UPDATE_FEED_URL`: the generic feed a release build checks;
 *   `DEFAULT_UPDATE_FEED_URL` when unset. It must be `https:`, carry no
 *   credentials, query or hash, and never be a GitHub host (K8), or the
 *   build fails.
 * - `TINYDOCY_UPDATE_PUBLIC_KEY`: base64 of the raw Ed25519 key the Linux
 *   manifests are signed with. Optional; a value that isn't a key fails
 *   the build. Without it, Linux builds check only and offer "Download
 *   update".
 *
 * A test build gets neither: it never checks the real feed, only a test's
 * own (`TINYDOCY_UPDATE_TEST_FEED`, a test hook).
 */

import { parseFeedUrl } from "../main/updater/feed-config";
import { publicKeyFromBase64 } from "../main/updater/manifest-signature";
import { DEFAULT_UPDATE_FEED_URL } from "../shared/app-identity";
import type { Flavor } from "./sync-url";

export function updateFeedDefines(
  flavor: Flavor,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (flavor === "test")
    return {
      "process.env.TINYDOCY_UPDATE_FEED_URL": JSON.stringify(""),
      "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": JSON.stringify(""),
    };
  const raw = env.TINYDOCY_UPDATE_FEED_URL?.trim() || DEFAULT_UPDATE_FEED_URL;
  const feed = parseFeedUrl(raw, { allowLoopbackHttp: false });
  if (!feed)
    throw new Error(
      "TINYDOCY_UPDATE_FEED_URL must be an https URL off GitHub, with no credentials, query or hash",
    );
  const key = env.TINYDOCY_UPDATE_PUBLIC_KEY?.trim() ?? "";
  if (key && !publicKeyFromBase64(key))
    throw new Error(
      "TINYDOCY_UPDATE_PUBLIC_KEY must be the base64 of a raw 32-byte Ed25519 key",
    );
  return {
    "process.env.TINYDOCY_UPDATE_FEED_URL": JSON.stringify(feed.href),
    "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": JSON.stringify(key),
  };
}
