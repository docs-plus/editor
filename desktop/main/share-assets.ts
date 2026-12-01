/**
 * Images in live documents, main's half (P4.4d; image store spec §5.1–§5.3,
 * wire contract `lib/sharing/share-assets-contract.ts`). Main holds the
 * share tokens, so it makes every asset request through `net.fetch`: the
 * renderer never sees a token and needs no `connect-src` for the server.
 *
 * **Upload** (`upload`): the document's referenced hashes, from the window
 * that holds it (only the renderer reads the Y.Doc), minus the ones
 * `share_blobs` already confirms for this share; the server says which of
 * the rest it lacks (`missing`, 500 at a time), the others are confirmed,
 * and the lacking ones present here are PUT, {@link UPLOADS_AT_ONCE} at a
 * time, each confirmed as it lands. The same call runs before a first
 * share's document upload and on every reconcile while live, so no queue
 * is ever stored: the state is the document plus `share_blobs`.
 * - The first refusal stops the run (in-flight PUTs finish). Quotas and a
 *   server not taking images are told apart, for the chip's notice.
 * - Images not on this computer are counted, never an error: the person
 *   was told in the pre-check, and a collaborator who has them uploads them.
 * - One run per document at a time; later calls queue behind it, and cost
 *   nothing once everything is confirmed.
 *
 * **Download** (`download`, joiners): each hash not present is fetched with
 * the share's token (edit or view), at most {@link DOWNLOADS_AT_ONCE} at a
 * time, the body capped at `MAX_ASSET_BYTES` while it streams. The storage
 * worker sniffs and rehashes before anything is stored (`putSharedAsset`),
 * so a mismatch is dropped as `invalid`, never retried. A 404 is
 * `not_uploaded` (the renderer retries with backoff and on
 * `asset_available`); 410 is `removed` (the operator) or `ended`.
 *
 * Nothing here logs a token, a body or a full hash.
 *
 * Electron-free: `fetch`, storage and the connection are injected.
 */
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { sniffImageType } from "@/lib/assets/sniff";
import type { ShareResult } from "@/lib/platform/share-service";
import {
  SHARE_ASSET_DEFAULTS,
  type ShareAssetsMode,
  shareAssetPath,
  shareAssetsMissingPath,
} from "@/lib/sharing/share-assets-contract";

import type { ConsentImages } from "../shared/ipc-contract";
import type { SafeFields } from "./diagnostics";
import type { StorageCall } from "./doc-handlers";
import type { ShareConnection } from "./share-service";

/**
 * Uploads in flight across every document (#343 review): the server allows
 * a few per address, and several shares or a NAT must never trip it.
 */
export const UPLOADS_AT_ONCE = 2;
/** Tries of one request the server answered 429 (`rate_limited`, `busy`). */
export const RATE_LIMIT_TRIES = 3;
/** The longest `retryAfter` waited before trying again. */
export const MAX_RETRY_WAIT_MS = 30_000;
export const DOWNLOADS_AT_ONCE = 2;
/** One asset request (2 MiB on a slow link), then it counts as offline. */
export const ASSET_REQUEST_TIMEOUT_MS = 60_000;
/** The worker's and the server's batch size. */
const BATCH = SHARE_ASSET_DEFAULTS.maxMissingHashes;

/** Why an upload run stopped early. */
export type AssetRefusal =
  /** This share's image bytes or count limit (`share_asset_quota`/`count`). */
  | "asset_quota"
  /** The server isn't taking images: `HOCUS_ASSETS`, or its store is full. */
  | "assets_disabled"
  /** One image the server won't take (blocked, too large, metadata, type). */
  | "asset_refused"
  | "sharing_stopped"
  | "forbidden"
  | "rate_limited"
  | "offline"
  | "server_error";

export type UploadReport = {
  /** Images the server lacked when this run asked. */
  total: number;
  uploaded: number;
  /** Referenced images this computer doesn't have. */
  missingLocal: number;
  refused: AssetRefusal | null;
};

export type DownloadOutcome =
  | "stored"
  /** 404: nobody has uploaded it yet (retry later, or on `asset_available`). */
  | "not_uploaded"
  /** 410 `removed`: the operator removed it, or the share. */
  | "removed"
  /** The share ended before it was downloaded. */
  | "ended"
  | "offline"
  | "rate_limited"
  /** The bytes weren't the image they claimed to be. */
  | "invalid"
  /** The document has no share to fetch it from. */
  | "unshared";

/** The asset fields of `/api/info` (contract `ShareAssetInfo`). */
export type AssetLimits = {
  mode: ShareAssetsMode;
  maxAssetBytes: number;
  maxShareAssetBytes: number;
  maxShareAssets: number;
};

/** What the pre-check sheet shows (spec §5.1, §7 "Share pre-check"). */
export type ImagePrecheck = ConsentImages;

export type ShareAssetsDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  call: StorageCall;
  /** The share's connection (main's `ShareService.connection`). */
  connection: (docId: string) => Promise<ShareResult<ShareConnection>>;
  onProgress?: (docId: string, done: number, total: number) => void;
  log?: (event: string, fields?: SafeFields) => void;
  sleep?: (ms: number) => Promise<void>;
};

const chunks = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/** Runs `work` over `items`, `limit` at a time, until `stop()` says so. */
async function pool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
  stop: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length && !stop()) {
      const item = items[next++] as T;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: limit }, lane));
}

/** A refusal's code from a response (status first, then the JSON body). */
export function refusalOf(status: number, error: unknown): AssetRefusal {
  if (status === 410) return "sharing_stopped";
  if (status === 403 || status === 401 || status === 404) return "forbidden";
  if (status === 429) return "rate_limited";
  if (error === "share_asset_quota" || error === "share_asset_count")
    return "asset_quota";
  if (error === "asset_store_full" || error === "assets_disabled")
    return "assets_disabled";
  if (status === 503) return "assets_disabled";
  if ([411, 413, 415, 422, 451].includes(status)) return "asset_refused";
  return "server_error";
}

/** Reads a body up to `cap` bytes; null past it (the rest is cancelled). */
async function readCapped(
  response: Response,
  cap: number,
): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    return whole.byteLength > cap ? null : whole;
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const body = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.byteLength;
  }
  return body;
}

/** The `/api/info` asset fields, with a pre-P4.4d server read as `off`. */
export function assetLimitsOf(info: Record<string, unknown>): AssetLimits {
  const features = info.features as { assets?: unknown } | undefined;
  const mode = features?.assets;
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? value
      : fallback;
  return {
    mode: mode === "on" || mode === "readonly" ? mode : "off",
    maxAssetBytes: number(
      info.maxAssetBytes,
      SHARE_ASSET_DEFAULTS.maxAssetBytes,
    ),
    maxShareAssetBytes: number(
      info.maxShareAssetBytes,
      SHARE_ASSET_DEFAULTS.maxShareAssetBytes,
    ),
    maxShareAssets: number(
      info.maxShareAssets,
      SHARE_ASSET_DEFAULTS.maxShareAssets,
    ),
  };
}

/** A counting semaphore: `run` waits for one of `size` slots. */
function slots(size: number) {
  let free = size;
  const queue: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => queue.push(resolve));
    try {
      return await run();
    } finally {
      const next = queue.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/** How long a 429 asks to wait, in ms (`Retry-After`, else the body's). */
async function retryAfterMs(response: Response): Promise<number> {
  let seconds = Number(response.headers.get("retry-after"));
  if (!Number.isFinite(seconds) || seconds <= 0) {
    try {
      const body = (await response.clone().json()) as { retryAfter?: unknown };
      seconds = Number(body.retryAfter);
    } catch {
      seconds = 1;
    }
  }
  if (!Number.isFinite(seconds) || seconds <= 0) seconds = 1;
  return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
}

export function createShareAssets(deps: ShareAssetsDeps) {
  const log = deps.log ?? (() => {});
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  /** Every document's uploads share these slots. */
  const uploadSlot = slots(UPLOADS_AT_ONCE);
  /** One upload run per document; later calls wait their turn. */
  const runs = new Map<string, Promise<unknown>>();
  /** One GET per document and hash, shared by every caller. */
  const gets = new Map<string, Promise<DownloadOutcome>>();

  const httpOf = (server: string) => server.replace(/^ws(s?):/, "http$1:");

  async function send(
    url: string,
    init: RequestInit,
  ): Promise<Response | "offline"> {
    try {
      return await deps.fetch(url, {
        ...init,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(ASSET_REQUEST_TIMEOUT_MS),
      });
    } catch {
      return "offline";
    }
  }

  /**
   * `send`, tried again after the server's `retryAfter` when it answers 429
   * (a per-address limit or a busy database), {@link RATE_LIMIT_TRIES}
   * times in all; the last answer is returned as it came.
   */
  async function sendRetrying(
    url: string,
    init: RequestInit,
  ): Promise<Response | "offline"> {
    for (let attempt = 1; ; attempt++) {
      const response = await send(url, init);
      if (
        response === "offline" ||
        response.status !== 429 ||
        attempt >= RATE_LIMIT_TRIES
      )
        return response;
      const wait = await retryAfterMs(response);
      await response.body?.cancel().catch(() => undefined);
      await sleep(wait);
    }
  }

  /** The JSON error code of a refusal, or null (an HTML page: a portal). */
  async function errorOf(response: Response): Promise<unknown> {
    const type = response.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/json")) return null;
    try {
      return ((await response.json()) as { error?: unknown }).error ?? null;
    } catch {
      return null;
    }
  }

  async function confirmedOf(shareId: string, hashes: readonly string[]) {
    const found = new Set<string>();
    for (const batch of chunks(hashes, BATCH))
      for (const hash of await deps.call("confirmedShareBlobs", {
        shareId,
        hashes: batch,
      }))
        found.add(hash);
    return found;
  }

  async function confirm(shareId: string, hashes: readonly string[]) {
    for (const batch of chunks(hashes, BATCH))
      await deps.call("confirmShareBlobs", { shareId, hashes: batch });
  }

  /** The image sizes and counts the consent window shows. */
  async function precheck(
    hexes: readonly string[],
    limits: AssetLimits,
  ): Promise<ImagePrecheck> {
    const unique = [...new Set(hexes)];
    let bytes = 0;
    let present = 0;
    let overLimit = 0;
    for (const batch of chunks(unique, BATCH))
      for (const { size } of await deps.call("assetSizes", { hexes: batch })) {
        present += 1;
        bytes += size;
        if (size > limits.maxAssetBytes) overLimit += 1;
      }
    return {
      count: unique.length,
      bytes,
      missing: unique.length - present,
      overLimit,
      ...limits,
    };
  }

  async function uploadNow(
    docId: string,
    hexes: readonly string[],
    recheck: boolean,
  ): Promise<UploadReport> {
    const report: UploadReport = {
      total: 0,
      uploaded: 0,
      missingLocal: 0,
      refused: null,
    };
    const row = await deps.call("getRemote", { docId });
    if (
      row?.role !== "edit" ||
      (row.status !== "pending" && row.status !== "live")
    )
      return { ...report, refused: "forbidden" };
    const connection = await deps.connection(docId);
    if (!connection.ok || connection.value.role !== "edit")
      return { ...report, refused: "forbidden" };
    const { token } = connection.value;
    const base = httpOf(connection.value.server);
    const { shareId } = row;
    // Only this document's own images (its doc_blobs rows).
    const own = new Set<string>();
    for (const batch of chunks([...new Set(hexes)], BATCH))
      for (const hex of await deps.call("docBlobHashes", {
        docId,
        hashes: batch,
      }))
        own.add(hex);
    const unique = [...own];
    // A recheck (every sync) asks the server about every image: its sweep
    // may have dropped one this device confirmed, and undo brought it back.
    const confirmed = recheck
      ? new Set<string>()
      : await confirmedOf(shareId, unique);
    const todo = unique.filter((hex) => !confirmed.has(hex));
    report.missingLocal = new Set(hexes).size - unique.length;
    if (todo.length === 0) return report;
    const present = new Set<string>();
    for (const batch of chunks(todo, BATCH))
      for (const hex of await deps.call("hasAssets", { hexes: batch }))
        present.add(hex);
    report.missingLocal += todo.length - present.size;
    const ask = todo.filter((hex) => present.has(hex));
    if (ask.length === 0) return report;

    // Which of them the server lacks for this share.
    const lacking: string[] = [];
    for (const batch of chunks(ask, BATCH)) {
      const response = await sendRetrying(
        base + shareAssetsMissingPath(shareId),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ hashes: batch }),
        },
      );
      if (response === "offline") return { ...report, refused: "offline" };
      if (!response.ok)
        return {
          ...report,
          refused: refusalOf(response.status, await errorOf(response)),
        };
      let missing: unknown;
      try {
        missing = ((await response.json()) as { missing?: unknown }).missing;
      } catch {
        return { ...report, refused: "offline" };
      }
      if (!Array.isArray(missing)) return { ...report, refused: "offline" };
      const asked = new Set(batch);
      const lackingHere = new Set(
        missing.filter(
          (hex): hex is string => typeof hex === "string" && asked.has(hex),
        ),
      );
      lacking.push(...batch.filter((hex) => lackingHere.has(hex)));
      await confirm(
        shareId,
        batch.filter((hex) => !lackingHere.has(hex)),
      );
    }
    report.total = lacking.length;
    if (lacking.length === 0) return report;
    deps.onProgress?.(docId, 0, report.total);

    await pool(
      lacking,
      UPLOADS_AT_ONCE,
      async (hex) => {
        // Inside the slot: waiting lanes hold no bytes, and a share that
        // went meanwhile (Cancel, Stop sharing) sends nothing more. A 429's
        // wait keeps its slot on purpose: the server's limit is per
        // address, so other documents' uploads must wait too.
        const response = await uploadSlot(async () => {
          const current = await deps.call("getRemote", { docId });
          if (
            current?.shareId !== shareId ||
            (current.status !== "pending" && current.status !== "live")
          )
            return "gone" as const;
          const stored = await deps.call("readAsset", { hex });
          if (!stored) return "missing" as const;
          return sendRetrying(base + shareAssetPath(shareId, hex), {
            method: "PUT",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": stored.mime,
            },
            // The worker's reply owns a plain ArrayBuffer (never shared).
            body: stored.bytes as Uint8Array<ArrayBuffer>,
          });
        });
        if (response === "gone") {
          report.refused ??= "sharing_stopped";
          return;
        }
        if (response === "missing") {
          report.missingLocal += 1;
          return;
        }
        if (response === "offline") {
          report.refused ??= "offline";
          return;
        }
        if (!response.ok) {
          const refusal = refusalOf(response.status, await errorOf(response));
          log("share_asset_refused", { code: refusal, hash: hex.slice(0, 8) });
          report.refused ??= refusal;
          return;
        }
        await response.body?.cancel().catch(() => undefined);
        await confirm(shareId, [hex]);
        report.uploaded += 1;
        deps.onProgress?.(docId, report.uploaded, report.total);
      },
      () => report.refused !== null,
    );
    return report;
  }

  /**
   * Uploads what the share lacks of `hexes` (the document's full
   * referenced set). Runs one at a time per document. `recheck` asks the
   * server about every image, confirmed or not (each sync); without it,
   * images `share_blobs` confirms are skipped (an edit's reconcile).
   */
  function upload(
    docId: string,
    hexes: readonly string[],
    options: { recheck?: boolean } = {},
  ): Promise<UploadReport> {
    const previous = runs.get(docId) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => uploadNow(docId, hexes, options.recheck === true));
    runs.set(docId, run);
    void run.finally(() => {
      if (runs.get(docId) === run) runs.delete(docId);
    });
    return run;
  }

  async function getOne(
    docId: string,
    shareId: string,
    base: string,
    token: string,
    hex: string,
  ): Promise<DownloadOutcome> {
    const response = await sendRetrying(base + shareAssetPath(shareId, hex), {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    if (response === "offline") return "offline";
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      // A row this device holds was wrong (a sweep): upload it again.
      await deps.call("forgetShareBlobs", { shareId, hashes: [hex] });
      return "not_uploaded";
    }
    if (response.status === 410)
      return (await errorOf(response)) === "removed" ? "removed" : "ended";
    if (response.status === 429) {
      await response.body?.cancel().catch(() => undefined);
      return "rate_limited";
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return "offline";
    }
    const bytes = await readCapped(response, MAX_ASSET_BYTES).catch(() => null);
    if (!bytes) return "invalid";
    const mime = sniffImageType(bytes);
    if (!mime) return "invalid";
    try {
      await deps.call("putSharedAsset", {
        input: { docId, bytes, mime, hex },
        shareId,
      });
      return "stored";
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "invalid_image" || code === "too_large") {
        log("share_asset_invalid", { hash: hex.slice(0, 8) });
        return "invalid";
      }
      // The share went meanwhile, or the disk: shown as missing for now.
      return code === "not_found" ? "ended" : "offline";
    }
  }

  /** Fetches each of `hexes` not stored here (joiners; spec §5.3). */
  async function download(
    docId: string,
    hexes: readonly string[],
  ): Promise<{ hex: string; outcome: DownloadOutcome }[]> {
    const unique = [...new Set(hexes)];
    const outcomes = new Map<string, DownloadOutcome>();
    const present = new Set<string>();
    for (const batch of chunks(unique, BATCH))
      for (const hex of await deps.call("hasAssets", { hexes: batch }))
        present.add(hex);
    for (const hex of present) outcomes.set(hex, "stored");
    const wanted = unique.filter((hex) => !present.has(hex));
    const answer = () =>
      unique.map((hex) => ({
        hex,
        outcome: outcomes.get(hex) ?? ("unshared" as const),
      }));
    if (wanted.length === 0) return answer();
    const row = await deps.call("getRemote", { docId });
    if (!row || row.status === "pending") return answer();
    if (row.status === "ended" || row.status === "removed") {
      for (const hex of wanted) outcomes.set(hex, "ended");
      return answer();
    }
    const connection = await deps.connection(docId);
    if (!connection.ok) return answer();
    const base = httpOf(connection.value.server);
    const { token } = connection.value;
    await pool(wanted, DOWNLOADS_AT_ONCE, async (hex) => {
      const key = `${docId}:${hex}`;
      let get = gets.get(key);
      if (!get) {
        get = getOne(docId, row.shareId, base, token, hex);
        gets.set(key, get);
        void get.finally(() => gets.delete(key));
      }
      outcomes.set(hex, await get);
    });
    return answer();
  }

  return { precheck, upload, download };
}

export type ShareAssetsMain = ReturnType<typeof createShareAssets>;
