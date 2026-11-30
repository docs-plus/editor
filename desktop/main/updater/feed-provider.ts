/**
 * The update feed's electron-updater provider (P3.3): electron-updater's
 * generic provider, plus what TinyDocy needs around it.
 *
 * - **Signed Linux manifests** (plan §7, spike S3 row 4): with a public
 *   key, the channel file's `.sig` envelope is checked over the exact
 *   bytes that are then parsed (`manifest-signature.ts`), before anything
 *   is downloaded. A refusal fails the check; nothing is offered.
 * - **One origin**: every file the manifest names must be on the feed's
 *   own origin, so a manifest can't point the download at another host
 *   (GitHub included, K8). Main also cancels any request of the updater's
 *   network session that leaves that origin (redirects included).
 * - **No identifier sent**: electron-updater adds `x-user-staging-id`, a
 *   random id kept in `userData`, to every request. Staging is decided
 *   here, on this computer, so the header is dropped: a check sends only
 *   what the URL and the HTTP client say (Settings › Updates' privacy line).
 *
 * The channel is electron-updater's: `latest` or `beta`, set either by
 * the provider options (the computed default) or by the person's choice
 * (`updater.channel`), plus the OS suffix (`-mac`, `-linux`).
 */
import type { KeyObject } from "node:crypto";

import type {
  AppUpdater,
  ResolvedUpdateFileInfo,
  UpdateInfo,
} from "electron-updater";
// The provider module itself, not the package entry: its imports never
// reach `electron`, whose npm entry downloads the binary when it's
// missing, so the unit tests load this without Electron (#240 review).
import {
  Provider,
  type ProviderRuntimeOptions,
  parseUpdateInfo,
  resolveFiles,
} from "electron-updater/out/providers/Provider";

import {
  MAX_UPDATE_MANIFEST_BYTES,
  MAX_UPDATE_SIGNATURE_BYTES,
} from "../../shared/limits";
import { type VerifyRefusal, verifyManifest } from "./manifest-signature";

/** The newest accepted issue time per channel file (replay guard). */
export type IssuedAtStore = {
  get(file: string): number | null;
  set(file: string, issuedAt: number): void;
};

export type FeedProviderOptions = {
  provider: "custom";
  updateProvider: typeof FeedProvider;
  /** The feed, ending in "/". */
  url: string;
  /** The computed default when the person chose none (`latest`, `beta`). */
  channel: string | null;
  /** Linux: the manifest key; null checks no signature. */
  publicKey: KeyObject | null;
  issuedAt: IssuedAtStore;
  now: () => number;
  onRefused: (reason: VerifyRefusal | "foreign_file" | "too_large") => void;
};

export class FeedRefusedError extends Error {
  readonly code = "ERR_TINYDOCY_FEED_REFUSED";
  constructor(readonly reason: string) {
    super(`update feed refused: ${reason}`);
  }
}

const STAGING_HEADER = "x-user-staging-id";

/** A manifest's `version`, read only after its signature held. */
function versionOf(file: string, url: URL) {
  return (manifest: Uint8Array): string | null => {
    try {
      const text = Buffer.from(manifest).toString("utf8");
      return parseUpdateInfo(text, file, url).version;
    } catch {
      return null;
    }
  };
}

export class FeedProvider extends Provider<UpdateInfo> {
  private readonly baseUrl: URL;

  constructor(
    private readonly options: FeedProviderOptions,
    private readonly updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions,
  ) {
    super(runtimeOptions);
    this.baseUrl = new URL(options.url);
  }

  /** `latest-linux.yml`, `beta-mac.yml`, `latest.yml`, … */
  get channelFile(): string {
    const channel = this.updater.channel || this.options.channel;
    const name =
      channel == null
        ? this.getDefaultChannelName()
        : this.getCustomChannelName(channel);
    return `${name}.yml`;
  }

  override setRequestHeaders(value: Record<string, unknown> | null): void {
    if (value === null) {
      super.setRequestHeaders(null);
      return;
    }
    const rest = Object.fromEntries(
      Object.entries(value).filter(
        ([key]) => key.toLowerCase() !== STAGING_HEADER,
      ),
    ) as Record<string, string>;
    super.setRequestHeaders(Object.keys(rest).length > 0 ? rest : null);
  }

  /** A feed URL with electron-updater's cache-busting query (CDN halts). */
  private feedUrl(path: string): URL {
    const url = new URL(path, this.baseUrl);
    url.search = `noCache=${Date.now().toString(32)}`;
    return url;
  }

  private refuse(
    reason: VerifyRefusal | "foreign_file" | "too_large",
  ): FeedRefusedError {
    this.options.onRefused(reason);
    return new FeedRefusedError(reason);
  }

  async getLatestVersion(): Promise<UpdateInfo> {
    const file = this.channelFile;
    const manifestUrl = this.feedUrl(file);
    const text = (await this.httpRequest(manifestUrl)) ?? "";
    const manifest = Buffer.from(text, "utf8");
    if (manifest.length > MAX_UPDATE_MANIFEST_BYTES)
      throw this.refuse("too_large");
    const { publicKey } = this.options;
    if (publicKey) {
      const signatureText =
        (await this.httpRequest(this.feedUrl(`${file}.sig`))) ?? "";
      if (Buffer.byteLength(signatureText) > MAX_UPDATE_SIGNATURE_BYTES)
        throw this.refuse("too_large");
      const verdict = verifyManifest({
        manifest,
        signatureText,
        publicKey,
        file,
        feed: this.baseUrl.href,
        versionOf: versionOf(file, manifestUrl),
        now: this.options.now(),
        newestIssuedAt: this.options.issuedAt.get(file),
      });
      if (!verdict.ok) throw this.refuse(verdict.reason);
      this.options.issuedAt.set(file, verdict.issuedAt);
    }
    const info = parseUpdateInfo(text, file, manifestUrl);
    // Every download stays on the feed's origin (K8).
    for (const resolved of this.resolveFiles(info))
      if (resolved.url.origin !== this.baseUrl.origin)
        throw this.refuse("foreign_file");
    return info;
  }

  resolveFiles(updateInfo: UpdateInfo): ResolvedUpdateFileInfo[] {
    return resolveFiles(updateInfo, this.baseUrl);
  }
}
