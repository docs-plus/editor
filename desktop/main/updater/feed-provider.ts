/**
 * The update feed's electron-updater provider (P3.3): electron-updater's
 * generic provider, plus what TinyDocy needs around it.
 *
 * - **Signed Linux manifests** (plan §7, spike S3 row 4): with a public
 *   key, the channel file's `.sig` envelope is checked over the exact
 *   bytes received, which are then parsed (`manifest-signature.ts`),
 *   before anything is downloaded. A refusal fails the check; nothing is
 *   offered. Channel files and signatures are read through `fetch` with a
 *   size cap enforced while streaming.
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
import {
  type Accepted,
  type VerifyRefusal,
  verifyManifest,
} from "./manifest-signature";

/** The newest manifest accepted per channel file (replay guard). */
export type AcceptedStore = {
  get(file: string): Accepted | null;
  set(file: string, accepted: Accepted): void;
};

export type Refusal = VerifyRefusal | "foreign_file" | "too_large";

export class FeedRefusedError extends Error {
  readonly code = "ERR_TINYDOCY_FEED_REFUSED";
  constructor(readonly reason: string) {
    super(`update feed refused: ${reason}`);
  }
}

/**
 * A response's body, read until `maxBytes` and no further: a feed that
 * sends more is refused while streaming, never buffered whole.
 */
export async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.ok)
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      statusCode: response.status,
    });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new FeedRefusedError("too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FeedRefusedError("too_large");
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

export type FeedProviderOptions = {
  provider: "custom";
  updateProvider: typeof FeedProvider;
  /** The feed, ending in "/". */
  url: string;
  /** The computed default when the person chose none (`latest`, `beta`). */
  channel: string | null;
  /** Linux: the manifest key; null checks no signature. */
  publicKey: KeyObject | null;
  accepted: AcceptedStore;
  /** This build's time: no older Linux manifest is accepted. */
  notBefore: number | null;
  now: () => number;
  /**
   * A GET of a feed URL: main passes the updater session's `fetch` (its
   * requests are confined to the feed's origin); tests pass `fetch`.
   */
  fetch: (url: URL) => Promise<Response>;
  onRefused: (reason: Refusal) => void;
};

const STAGING_HEADER = "x-user-staging-id";

const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** A manifest's `version`, read only after its signature held. */
function versionOf(file: string, url: URL) {
  return (manifest: Uint8Array): string | null => {
    try {
      return parseUpdateInfo(utf8(manifest), file, url).version;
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

  private refuse(reason: Refusal): FeedRefusedError {
    this.options.onRefused(reason);
    return new FeedRefusedError(reason);
  }

  /** The bytes at a feed path, capped while streaming. */
  private async bytes(url: URL, maxBytes: number): Promise<Uint8Array> {
    try {
      return await readCapped(await this.options.fetch(url), maxBytes);
    } catch (error) {
      if (error instanceof FeedRefusedError) throw this.refuse("too_large");
      throw error;
    }
  }

  async getLatestVersion(): Promise<UpdateInfo> {
    const file = this.channelFile;
    const manifestUrl = this.feedUrl(file);
    // The exact bytes: verified as sent, then parsed.
    const manifest = await this.bytes(manifestUrl, MAX_UPDATE_MANIFEST_BYTES);
    const { publicKey } = this.options;
    if (publicKey) {
      const signature = await this.bytes(
        this.feedUrl(`${file}.sig`),
        MAX_UPDATE_SIGNATURE_BYTES,
      );
      const verdict = verifyManifest({
        manifest,
        signatureText: utf8(signature),
        publicKey,
        file,
        feed: this.baseUrl.href,
        versionOf: versionOf(file, manifestUrl),
        now: this.options.now(),
        newest: this.options.accepted.get(file),
        notBefore: this.options.notBefore,
      });
      if (!verdict.ok) throw this.refuse(verdict.reason);
      this.options.accepted.set(file, {
        issuedAt: verdict.issuedAt,
        sha512: verdict.sha512,
      });
    }
    const info = parseUpdateInfo(utf8(manifest), file, manifestUrl);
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
