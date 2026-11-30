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
 * - `TINYDOCY_UPDATE_PUBLISHER_NAME`: the Windows signing certificate's
 *   full subject DN, set by the release job that signs (P3.2). Windows
 *   checks every downloaded installer's Authenticode signature against it;
 *   without it a Windows build is unsigned and offers "Download update".
 * - `TINYDOCY_UPDATE_MAC_TEAM_ID`: the Apple Team ID a macOS release is
 *   signed with (P3.2). Without it a macOS build offers "Download update".
 * - `TINYDOCY_BUILD_TIME`: when this was built (ISO). A Linux manifest
 *   signed before it is refused, so a new install can't be fed an old one.
 *
 * A test build gets none of the first three: it never checks the real
 * feed, only a test's own (`TINYDOCY_UPDATE_TEST_FEED`, a test hook).
 */

import {
  parseFeedUrl,
  parseMacTeamId,
  parsePublisherName,
} from "../main/updater/feed-config";
import { publicKeyFromBase64 } from "../main/updater/manifest-signature";
import { DEFAULT_UPDATE_FEED_URL } from "../shared/app-identity";
import type { Flavor } from "./sync-url";

export function updateFeedDefines(
  flavor: Flavor,
  env: Record<string, string | undefined>,
  now: Date = new Date(),
): Record<string, string> {
  const buildTime = {
    "process.env.TINYDOCY_BUILD_TIME": JSON.stringify(now.toISOString()),
  };
  if (flavor === "test")
    return {
      "process.env.TINYDOCY_UPDATE_FEED_URL": JSON.stringify(""),
      "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": JSON.stringify(""),
      "process.env.TINYDOCY_UPDATE_PUBLISHER_NAME": JSON.stringify(""),
      "process.env.TINYDOCY_UPDATE_MAC_TEAM_ID": JSON.stringify(""),
      ...buildTime,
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
  const publisher = env.TINYDOCY_UPDATE_PUBLISHER_NAME?.trim() ?? "";
  if (publisher && !parsePublisherName(publisher))
    throw new Error(
      "TINYDOCY_UPDATE_PUBLISHER_NAME must be printable ASCII, at most 400 characters",
    );
  const teamId = env.TINYDOCY_UPDATE_MAC_TEAM_ID?.trim() ?? "";
  if (teamId && !parseMacTeamId(teamId))
    throw new Error(
      "TINYDOCY_UPDATE_MAC_TEAM_ID must be a 10-character Apple Team ID",
    );
  return {
    "process.env.TINYDOCY_UPDATE_FEED_URL": JSON.stringify(feed.href),
    "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": JSON.stringify(key),
    "process.env.TINYDOCY_UPDATE_PUBLISHER_NAME": JSON.stringify(publisher),
    "process.env.TINYDOCY_UPDATE_MAC_TEAM_ID": JSON.stringify(teamId),
    ...buildTime,
  };
}
