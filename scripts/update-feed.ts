/**
 * The desktop update feed's operator tool (P3.3; runbook
 * `docs/operations/desktop-update-feed.md`). It edits and signs the channel
 * files on a copy of the feed; uploading them is the release job's or the
 * owner's.
 *
 *   bun scripts/update-feed.ts keygen --out <dir>
 *       A new Ed25519 pair: `<dir>/update-signing-key.pem` (private, 0600,
 *       never committed) and the public key's base64 on stdout, for
 *       `TINYDOCY_UPDATE_PUBLIC_KEY`.
 *   bun scripts/update-feed.ts sign --key <pem> --feed <url> [--days 30] <file.yml>...
 *       Writes `<file.yml>.sig` (the Linux manifests' signed envelope),
 *       valid for `--days` (default 30, at most 90). Re-sign before it
 *       expires: an expired manifest is refused, and Linux installs stop
 *       finding updates until it is signed again.
 *   bun scripts/update-feed.ts stage <percent> [--key <pem> --feed <url>] [--days 30] <file.yml>...
 *       Sets `stagingPercentage` (0 halts a rollout, test strategy §5.5)
 *       and signs the Linux files again. A `-linux` file needs `--key`.
 *   bun scripts/update-feed.ts verify --public <base64> --feed <url> <file.yml>...
 *       Checks each file against its `.sig`, as the app does.
 *
 * Halting always uses 0, never a small percentage: electron-updater 6.8.11
 * offers an update when its per-install number is below the percentage,
 * so 0 offers it to nobody (a manual check included).
 */

import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { parseFeedUrl } from "../desktop/main/updater/feed-config";
import {
  DEFAULT_VALIDITY_DAYS,
  privateKeyFromPem,
  publicKeyFromBase64,
  rawPublicKeyBase64,
  signManifest,
  verifyManifest,
} from "../desktop/main/updater/manifest-signature";

/** `stagingPercentage: <n>` replaced, or added at the end. */
export function setStagingPercentage(text: string, percent: number): string {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100)
    throw new Error("the percentage must be a whole number from 0 to 100");
  const line = `stagingPercentage: ${percent}`;
  if (/^stagingPercentage:.*$/m.test(text))
    return text.replace(/^stagingPercentage:.*$/m, line);
  return `${text.replace(/\n*$/, "\n")}${line}\n`;
}

/** The `version` a channel file offers. */
export function manifestVersion(text: string): string {
  const parsed = Bun.YAML.parse(text) as { version?: unknown } | null;
  if (typeof parsed?.version !== "string")
    throw new Error("the manifest has no version");
  return parsed.version;
}

/** Linux channel files are the signed ones (`latest-linux.yml`, `beta-linux-arm64.yml`). */
export function isLinuxManifest(path: string): boolean {
  return /-linux(-[a-z0-9]+)?\.yml$/.test(basename(path));
}

function feedArg(value: string | undefined): string {
  const feed = parseFeedUrl(value, { allowLoopbackHttp: true });
  if (!feed)
    throw new Error("--feed must be the feed URL the app was built with");
  return feed.href;
}

export function signFile(
  path: string,
  pem: string,
  feed: string,
  now = new Date(),
  days = DEFAULT_VALIDITY_DAYS,
): void {
  const manifest = readFileSync(path);
  const signature = signManifest({
    manifest,
    file: basename(path),
    feed: feedArg(feed),
    version: manifestVersion(manifest.toString("utf8")),
    issuedAt: now,
    expiresAt: new Date(now.getTime() + days * 24 * 60 * 60 * 1000),
    privateKey: privateKeyFromPem(pem),
  });
  writeFileSync(`${path}.sig`, signature);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  args.splice(index, 2);
  return value;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const args = [...rest];
  if (command === "keygen") {
    const out = option(args, "--out");
    if (!out) throw new Error("keygen needs --out <dir>");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const path = join(out, "update-signing-key.pem");
    writeFileSync(
      path,
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      { mode: 0o600, flag: "wx" },
    );
    console.error(`[update-feed] private key: ${path} (keep it secret)`);
    console.log(rawPublicKeyBase64(publicKey));
    return 0;
  }
  if (command === "sign" || command === "stage") {
    const percent = command === "stage" ? Number(args.shift()) : null;
    const keyPath = option(args, "--key");
    const feed = option(args, "--feed");
    const daysArg = option(args, "--days");
    const days =
      daysArg === undefined ? DEFAULT_VALIDITY_DAYS : Number(daysArg);
    if (!Number.isInteger(days) || days < 1 || days > 90)
      throw new Error("--days must be a whole number from 1 to 90");
    if (args.length === 0) throw new Error(`${command} needs channel files`);
    const pem = keyPath ? readFileSync(keyPath, "utf8") : null;
    for (const path of args) {
      if (percent !== null)
        writeFileSync(
          path,
          setStagingPercentage(readFileSync(path, "utf8"), percent),
        );
      const linux = isLinuxManifest(path);
      if (command === "sign" || linux) {
        if (!pem || !feed)
          throw new Error(`${basename(path)} needs --key and --feed to sign`);
        signFile(path, pem, feed, new Date(), days);
      }
      console.log(
        `[update-feed] ${basename(path)}${percent === null ? "" : ` stagingPercentage ${percent}`}${command === "sign" || linux ? " signed" : ""}`,
      );
    }
    return 0;
  }
  if (command === "verify") {
    const key = publicKeyFromBase64(option(args, "--public"));
    const feed = feedArg(option(args, "--feed"));
    if (!key) throw new Error("--public must be the base64 public key");
    let failed = 0;
    for (const path of args) {
      const manifest = readFileSync(path);
      const verdict = verifyManifest({
        manifest,
        signatureText: readFileSync(`${path}.sig`, "utf8"),
        publicKey: key,
        file: basename(path),
        feed,
        versionOf: (bytes) =>
          manifestVersion(Buffer.from(bytes).toString("utf8")),
        now: Date.now(),
        newest: null,
        notBefore: null,
      });
      if (!verdict.ok) failed += 1;
      console.log(
        `[update-feed] ${basename(path)} ${verdict.ok ? "valid" : `refused: ${verdict.reason}`}`,
      );
    }
    return failed === 0 ? 0 : 1;
  }
  console.error(
    "usage: bun scripts/update-feed.ts keygen|sign|stage|verify … (see the header)",
  );
  return 2;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`[update-feed] ${(error as Error).message}`);
    process.exit(1);
  }
}
