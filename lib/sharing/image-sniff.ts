/**
 * What an uploaded share asset really is (image store design §4.2 checks
 * 8–10): the type from its magic bytes, never the client's header; its
 * dimensions from the header alone (no decode); and, for JPEG, whether it
 * still carries an Exif APP1 segment. Pure and bounded: it reads only the
 * bytes it is given and never allocates more than a few numbers.
 */
import type { ShareAssetType } from "@/lib/sharing/share-assets-contract";

export type SniffedImage = {
  type: ShareAssetType;
  /** null when the header holds no readable size. */
  width: number | null;
  height: number | null;
  /** JPEG only: an APP1 segment that starts `Exif\0\0`. */
  exif: boolean;
};

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0) =>
  bytes.length >= at + prefix.length &&
  prefix.every((value, i) => bytes[at + i] === value);

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF87 = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61];
const GIF89 = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) =>
  b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) =>
  ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];

function png(bytes: Uint8Array): SniffedImage {
  // The first chunk must be IHDR: width and height at 16 and 20.
  const ihdr = bytes.length >= 24 && startsWith(bytes, ascii("IHDR"), 12);
  return {
    type: "image/png",
    width: ihdr ? u32be(bytes, 16) : null,
    height: ihdr ? u32be(bytes, 20) : null,
    exif: false,
  };
}

function gif(bytes: Uint8Array): SniffedImage {
  const ok = bytes.length >= 10;
  return {
    type: "image/gif",
    width: ok ? u16le(bytes, 6) : null,
    height: ok ? u16le(bytes, 8) : null,
    exif: false,
  };
}

function webp(bytes: Uint8Array): SniffedImage {
  const chunk = String.fromCharCode(...bytes.subarray(12, 16));
  let width: number | null = null;
  let height: number | null = null;
  if (chunk === "VP8X" && bytes.length >= 30) {
    width = u24le(bytes, 24) + 1;
    height = u24le(bytes, 27) + 1;
  } else if (
    chunk === "VP8L" &&
    bytes.length >= 25 &&
    bytes[20] === 0x2f // the lossless signature byte
  ) {
    const bits =
      bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (
    chunk === "VP8 " &&
    bytes.length >= 30 &&
    startsWith(bytes, [0x9d, 0x01, 0x2a], 23) // the key frame start code
  ) {
    width = u16le(bytes, 26) & 0x3fff;
    height = u16le(bytes, 28) & 0x3fff;
  }
  return { type: "image/webp", width, height, exif: false };
}

/** Start-of-frame markers that carry the size (not DHT, JPG or DAC). */
const isSof = (marker: number) =>
  marker >= 0xc0 &&
  marker <= 0xcf &&
  marker !== 0xc4 &&
  marker !== 0xc8 &&
  marker !== 0xcc;

function jpeg(bytes: Uint8Array): SniffedImage {
  let width: number | null = null;
  let height: number | null = null;
  let exif = false;
  let i = 2;
  // Walk the marker segments up to the start of scan; never past the end.
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = u16be(bytes, i + 2);
    if (length < 2) break;
    const body = i + 4;
    if (marker === 0xe1 && startsWith(bytes, [...ascii("Exif"), 0, 0], body))
      exif = true;
    if (isSof(marker) && body + 5 <= bytes.length && width === null) {
      height = u16be(bytes, body + 1);
      width = u16be(bytes, body + 3);
    }
    i += 2 + length;
  }
  return { type: "image/jpeg", width, height, exif };
}

/** The image `bytes` hold, or null for anything else (SVG, HTML, PDF, …). */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  if (startsWith(bytes, PNG)) return png(bytes);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return jpeg(bytes);
  if (startsWith(bytes, GIF87) || startsWith(bytes, GIF89)) return gif(bytes);
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return webp(bytes);
  return null;
}
