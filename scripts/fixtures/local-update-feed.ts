/**
 * Q11's local generic update feed (test strategy §1.9, P3.3): a Bun static
 * server on 127.0.0.1 that serves a folder as electron-updater's generic
 * feed, plus helpers that write a release into it (channel files and a
 * payload whose SHA-512 matches). The update tests point the app at it
 * with `TINYDOCY_UPDATE_TEST_FEED`; nothing here ever reaches the network.
 *
 *   bun scripts/fixtures/local-update-feed.ts <dir> [--port 8787]
 *
 * It serves `<dir>` under `/feed/`, logs each request's path (no query),
 * marks channel files `no-cache` as the real feed host must (runbook
 * "Owner actions"), and refuses anything outside `<dir>`.
 */
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export const FEED_PREFIX = "/feed/";

export type LocalFeed = {
  /** `http://127.0.0.1:<port>/feed/` */
  url: string;
  dir: string;
  /** Every request's path, in order (`/feed/latest-mac.yml`). */
  requests: string[];
  /** Each request's headers, in the same order. */
  headers: Headers[];
  /** Feed file → URL it answers with a 302 to (a hostile feed's redirect). */
  redirects: Map<string, string>;
  stop(): void;
};

export function startLocalFeed(options: {
  dir: string;
  port?: number;
}): LocalFeed {
  const root = realpathSync(options.dir);
  const requests: string[] = [];
  const headers: Headers[] = [];
  const redirects = new Map<string, string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push(pathname);
      headers.push(request.headers);
      if (request.method !== "GET" && request.method !== "HEAD")
        return new Response("method", { status: 405 });
      if (!pathname.startsWith(FEED_PREFIX))
        return new Response("not found", { status: 404 });
      let name: string;
      let path: string;
      try {
        // A malformed escape (`%E0%A4%A`) is a 404 too.
        name = decodeURIComponent(pathname.slice(FEED_PREFIX.length));
        const target = redirects.get(name);
        if (target) return Response.redirect(target, 302);
        path = resolve(root, name);
        if (!path.startsWith(root + sep))
          return new Response("not found", { status: 404 });
        // No symbolic link out of the folder, and only regular files.
        if (realpathSync(path) !== path || !statSync(path).isFile())
          return new Response("not found", { status: 404 });
      } catch {
        return new Response("not found", { status: 404 });
      }
      const cache = /\.yml(\.sig)?$/.test(name)
        ? "no-cache"
        : "public, max-age=31536000, immutable";
      return new Response(Bun.file(path), {
        headers: { "Cache-Control": cache },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}${FEED_PREFIX}`,
    dir: root,
    requests,
    headers,
    redirects,
    stop: () => {
      server.stop(true);
    },
  };
}

export type FeedPlatform = "darwin" | "win32" | "linux";

/** electron-updater's channel file for a channel (`latest`, `beta`). */
export function channelFileName(
  channel: string,
  platform: FeedPlatform,
  arch: string = process.arch,
): string {
  if (platform === "win32") return `${channel}.yml`;
  if (platform === "darwin") return `${channel}-mac.yml`;
  return `${channel}-linux${arch === "x64" ? "" : `-${arch}`}.yml`;
}

/** The payload name electron-updater picks for a platform. */
export function payloadName(
  version: string,
  platform: FeedPlatform,
  arch: string = process.arch,
): string {
  if (platform === "win32") return `tinydocy-${version}-setup.exe`;
  if (platform === "darwin") return `tinydocy-${version}-mac-${arch}.zip`;
  return `tinydocy-${version}-${arch === "x64" ? "x86_64" : arch}.AppImage`;
}

export type Release = {
  version: string;
  platform: FeedPlatform;
  arch?: string;
  /** Which channel files list it (stable builds also write `beta`). */
  channels?: string[];
  stagingPercentage?: number;
  /** The payload's bytes (a stand-in installer). */
  payload?: Uint8Array;
};

/** Writes a channel file's YAML: the shape electron-builder 26 writes. */
export function channelFileText(
  release: Release,
  file: { url: string; sha512: string; size: number },
): string {
  const lines = [
    `version: ${release.version}`,
    "files:",
    `  - url: ${file.url}`,
    `    sha512: ${file.sha512}`,
    `    size: ${file.size}`,
    `path: ${file.url}`,
    `sha512: ${file.sha512}`,
    `releaseDate: '2026-11-30T00:00:00.000Z'`,
  ];
  if (release.stagingPercentage !== undefined)
    lines.push(`stagingPercentage: ${release.stagingPercentage}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Writes a release into the feed folder: the payload, and each channel
 * file naming it. Returns the channel files written.
 */
export function writeRelease(dir: string, release: Release): string[] {
  mkdirSync(dir, { recursive: true });
  const arch = release.arch ?? process.arch;
  const payload =
    release.payload ?? new TextEncoder().encode(`tinydocy ${release.version}`);
  const url = payloadName(release.version, release.platform, arch);
  writeFileSync(join(dir, url), payload);
  const file = {
    url,
    sha512: createHash("sha512").update(payload).digest("base64"),
    size: payload.byteLength,
  };
  const text = channelFileText(release, file);
  return (release.channels ?? ["latest", "beta"]).map((channel) => {
    const name = channelFileName(channel, release.platform, arch);
    writeFileSync(join(dir, name), text);
    return name;
  });
}

function main(argv: string[]): void {
  const [dir, ...rest] = argv;
  if (!dir) {
    console.error(
      "usage: bun scripts/fixtures/local-update-feed.ts <dir> [--port 8787]",
    );
    process.exit(2);
  }
  const index = rest.indexOf("--port");
  const port = index >= 0 ? Number(rest[index + 1]) : 8787;
  const feed = startLocalFeed({ dir, port });
  console.log(`[local-update-feed] serving ${feed.dir} at ${feed.url}`);
}

if (import.meta.main) main(process.argv.slice(2));
