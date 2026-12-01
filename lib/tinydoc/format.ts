/**
 * The `.tinydoc` file format, `TINYDOC2` (image store design §5.4; seam S8,
 * D40). Pure and dependency-free: the desktop import, export and backups,
 * and the web Download (P2.10) share it.
 *
 * Layout, all lengths unsigned 32-bit little-endian:
 *
 * ```text
 * "TINYDOC2"  (8 bytes, ASCII)
 * u32 header length, then the header as UTF-8 JSON
 * u32 state length, then the Yjs state (one update)
 * the asset bytes, concatenated in header order
 * ```
 *
 * Each header asset is `{ hash: "sha256-<64 hex>", mime, size }` (P2.8+):
 * the bytes an `asset:sha256-<hex>` image in the state refers to. A reader
 * verifies every one (`lib/tinydoc/assets.ts`) and drops a mismatch, which
 * then shows as a missing image.
 *
 * The header carries `v: 2`, `minReader: 2` and `enc: null`. A reader
 * ignores keys it doesn't know and refuses a higher `minReader` or a
 * non-null `enc` ("made with a newer TinyDocy"). It carries the lineage
 * and the document schema, never the document id (S8c).
 *
 * `TINYDOC1` is neither written nor read (D40: nothing shipped with it).
 */

export const TINYDOC_MAGIC = "TINYDOC2";
/** The format this build writes, and the highest `minReader` it reads. */
export const TINYDOC_VERSION = 2;
/** Yjs update encoding v1 (`Y.encodeStateAsUpdate`). */
export const YJS_ENCODING = 1;
/** A header is a few hundred bytes; anything near this is hostile. */
export const MAX_HEADER_BYTES = 64 * 1024;
/** `IMPORT_MAX_BYTES` of the import guard (`lib/doc-migrations`). */
export const MAX_STATE_BYTES = 64 * 1024 * 1024;

export type TinydocAsset = { hash: string; mime: string; size: number };

/** One image a writer puts in the file: its digest, type and bytes. */
export type TinydocAssetInput = {
  hex: string;
  mime: string;
  bytes: Uint8Array;
};

/** The header's `hash` for a SHA-256 digest (the ref's algorithm form). */
export const tinydocAssetHash = (hex: string): string => `sha256-${hex}`;

export type TinydocHeader = {
  v: number;
  minReader: number;
  enc: null;
  lineage: string | null;
  yjs_encoding: number;
  schema: number;
  /** When the file was written (epoch ms), or null when the writer gave none. */
  savedAt: number | null;
  /** An array in a self-contained file; `"external"` in a backup folder. */
  assets: TinydocAsset[] | "external";
};

export type TinydocFile = {
  header: TinydocHeader;
  state: Uint8Array;
  /** The asset bytes the header lists, concatenated in header order. */
  assetBytes: Uint8Array;
};

export type TinydocError =
  /** Not a TinyDocy file, or a damaged one. */
  | "corrupt"
  /** A newer format, or an encrypted file. */
  | "too_new"
  /** The state is over {@link MAX_STATE_BYTES}. */
  | "too_large";

export type TinydocDecode =
  | { ok: true; file: TinydocFile }
  | { ok: false; error: TinydocError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encoder = new TextEncoder();

type TinydocHeaderInput = {
  lineage: string | null;
  schema: number;
  savedAt?: number | null;
  /**
   * The images, in the order given (document order keeps the file
   * deterministic, P2.8+); or `"external"` for a file in a backup or export
   * folder: its images are the `assets/` files beside it (image store
   * §5.4), not in the file.
   */
  assets?: readonly TinydocAssetInput[] | "external";
};

/** The header a writer puts in the file (one place, so sizes agree). */
function headerOf(
  input: TinydocHeaderInput,
  listed: readonly { hex: string; mime: string; size: number }[],
): TinydocHeader {
  return {
    v: TINYDOC_VERSION,
    minReader: TINYDOC_VERSION,
    enc: null,
    lineage: input.lineage,
    yjs_encoding: YJS_ENCODING,
    schema: input.schema,
    savedAt: input.savedAt ?? null,
    assets:
      input.assets === "external"
        ? "external"
        : listed.map((asset) => ({
            hash: tinydocAssetHash(asset.hex),
            mime: asset.mime,
            size: asset.size,
          })),
  };
}

/**
 * The whole file's size, framing included (magic, both length fields and
 * the header JSON), before any image is read: what an import's cap
 * checks. `assets` gives each image's digest, type and size.
 */
export function encodedTinydocSize(
  input: Omit<TinydocHeaderInput, "assets"> & {
    stateBytes: number;
    assets: readonly { hex: string; mime: string; size: number }[];
  },
): number {
  const { assets, stateBytes, ...rest } = input;
  const json = encoder.encode(JSON.stringify(headerOf(rest, assets)));
  let total = TINYDOC_MAGIC.length + 4 + json.byteLength + 4 + stateBytes;
  for (const asset of assets) total += asset.size;
  return total;
}

export function encodeTinydoc(
  input: TinydocHeaderInput & { state: Uint8Array },
): Uint8Array {
  const assets: readonly TinydocAssetInput[] =
    input.assets === "external" ? [] : (input.assets ?? []);
  const header = headerOf(
    input,
    assets.map((asset) => ({
      hex: asset.hex,
      mime: asset.mime,
      size: asset.bytes.byteLength,
    })),
  );
  const magic = encoder.encode(TINYDOC_MAGIC);
  const json = encoder.encode(JSON.stringify(header));
  let assetLength = 0;
  for (const asset of assets) assetLength += asset.bytes.byteLength;
  const out = new Uint8Array(
    magic.length + 4 + json.length + 4 + input.state.length + assetLength,
  );
  const view = new DataView(out.buffer);
  let at = 0;
  out.set(magic, at);
  at += magic.length;
  view.setUint32(at, json.length, true);
  at += 4;
  out.set(json, at);
  at += json.length;
  view.setUint32(at, input.state.length, true);
  at += 4;
  out.set(input.state, at);
  at += input.state.length;
  for (const asset of assets) {
    out.set(asset.bytes, at);
    at += asset.bytes.byteLength;
  }
  return out;
}

/** True when `bytes` start with the `TINYDOC2` magic. */
export function isTinydoc(bytes: Uint8Array): boolean {
  if (bytes.length < TINYDOC_MAGIC.length) return false;
  for (let i = 0; i < TINYDOC_MAGIC.length; i++)
    if (bytes[i] !== TINYDOC_MAGIC.charCodeAt(i)) return false;
  return true;
}

function parseHeader(json: unknown): TinydocHeader | TinydocError {
  if (typeof json !== "object" || json === null || Array.isArray(json))
    return "corrupt";
  const raw = json as Record<string, unknown>;
  const { v, minReader, enc } = raw;
  if (!Number.isSafeInteger(v) || !Number.isSafeInteger(minReader))
    return "corrupt";
  if ((minReader as number) > TINYDOC_VERSION || enc !== null) return "too_new";
  const yjsEncoding = raw.yjs_encoding ?? YJS_ENCODING;
  if (yjsEncoding !== YJS_ENCODING) return "too_new";
  const schema = raw.schema ?? 0;
  if (!Number.isSafeInteger(schema) || (schema as number) < 0) return "corrupt";
  const lineage =
    typeof raw.lineage === "string" && UUID.test(raw.lineage)
      ? raw.lineage.toLowerCase()
      : null;
  const assets = raw.assets ?? [];
  let parsedAssets: TinydocAsset[] | "external";
  if (assets === "external") parsedAssets = "external";
  else if (Array.isArray(assets)) {
    parsedAssets = [];
    for (const entry of assets) {
      const asset = entry as Partial<TinydocAsset> | null;
      if (
        !asset ||
        typeof asset.hash !== "string" ||
        typeof asset.mime !== "string" ||
        !Number.isSafeInteger(asset.size) ||
        (asset.size as number) < 0
      )
        return "corrupt";
      parsedAssets.push({
        hash: asset.hash,
        mime: asset.mime,
        size: asset.size as number,
      });
    }
  } else return "corrupt";
  const savedAt =
    Number.isSafeInteger(raw.savedAt) && (raw.savedAt as number) >= 0
      ? (raw.savedAt as number)
      : null;
  return {
    v: v as number,
    minReader: minReader as number,
    enc: null,
    lineage,
    yjs_encoding: YJS_ENCODING,
    schema: schema as number,
    savedAt,
    assets: parsedAssets,
  };
}

/**
 * Reads a `.tinydoc`. Every length is checked against the bytes present
 * and the caps before anything is copied, so a hostile file can't make the
 * reader allocate more than it holds. The state is returned as bytes; the
 * caller decodes it into a throwaway Y.Doc behind the import guard.
 */
export function decodeTinydoc(
  bytes: Uint8Array,
  { maxStateBytes = MAX_STATE_BYTES }: { maxStateBytes?: number } = {},
): TinydocDecode {
  if (!isTinydoc(bytes)) return { ok: false, error: "corrupt" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = TINYDOC_MAGIC.length;
  if (bytes.length < at + 4) return { ok: false, error: "corrupt" };
  const headerLength = view.getUint32(at, true);
  at += 4;
  if (headerLength > MAX_HEADER_BYTES || at + headerLength > bytes.length)
    return { ok: false, error: "corrupt" };
  let json: unknown;
  try {
    json = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(at, at + headerLength),
      ),
    );
  } catch {
    return { ok: false, error: "corrupt" };
  }
  at += headerLength;
  const header = parseHeader(json);
  if (typeof header === "string") return { ok: false, error: header };
  if (bytes.length < at + 4) return { ok: false, error: "corrupt" };
  const stateLength = view.getUint32(at, true);
  at += 4;
  if (stateLength > maxStateBytes) return { ok: false, error: "too_large" };
  if (stateLength === 0 || at + stateLength > bytes.length)
    return { ok: false, error: "corrupt" };
  const state = bytes.slice(at, at + stateLength);
  at += stateLength;
  return {
    ok: true,
    file: { header, state, assetBytes: bytes.slice(at) },
  };
}
