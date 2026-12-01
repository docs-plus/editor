/**
 * Minimal image files for the share asset tests: valid headers (what the
 * server sniffs) plus padding, never decoded. Each is a few dozen bytes
 * unless `pad` asks for more.
 */
const u32be = (value: number) => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
const u16be = (value: number) => [(value >>> 8) & 0xff, value & 0xff];
const u16le = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const u24le = (value: number) => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

function withPad(
  head: number[],
  pad: number,
  seed: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(head.length + pad);
  out.set(head);
  for (let i = 0; i < pad; i++) out[head.length + i] = (seed + i * 31) & 0xff;
  return out;
}

export function pngBytes(width: number, height: number, pad = 16, seed = 1) {
  return withPad(
    [
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...u32be(13),
      ...ascii("IHDR"),
      ...u32be(width),
      ...u32be(height),
      8,
      6,
      0,
      0,
      0,
      ...u32be(0),
    ],
    pad,
    seed,
  );
}

export function gifBytes(width: number, height: number, pad = 16, seed = 2) {
  return withPad(
    [...ascii("GIF89a"), ...u16le(width), ...u16le(height), 0, 0, 0],
    pad,
    seed,
  );
}

export function jpegBytes(
  width: number,
  height: number,
  options: { exif?: boolean; pad?: number; seed?: number } = {},
) {
  const app0 = [
    0xff,
    0xe0,
    ...u16be(16),
    ...ascii("JFIF"),
    0,
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
  ];
  const exifBody = [...ascii("Exif"), 0, 0, ...ascii("MM"), 0, 42];
  const app1 = options.exif
    ? [0xff, 0xe1, ...u16be(exifBody.length + 2), ...exifBody]
    : [];
  const sof0 = [
    0xff,
    0xc0,
    ...u16be(17),
    8,
    ...u16be(height),
    ...u16be(width),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ];
  const sos = [0xff, 0xda, ...u16be(8), 1, 1, 0, 0, 0x3f, 0];
  return withPad(
    [0xff, 0xd8, ...app0, ...app1, ...sof0, ...sos],
    options.pad ?? 16,
    options.seed ?? 3,
  );
}

export function webpBytes(width: number, height: number, pad = 16, seed = 4) {
  const vp8x = [
    ...ascii("VP8X"),
    ...u32be(10).reverse(),
    0,
    0,
    0,
    0,
    ...u24le(width - 1),
    ...u24le(height - 1),
  ];
  return withPad(
    [
      ...ascii("RIFF"),
      ...u32be(4 + vp8x.length + pad).reverse(),
      ...ascii("WEBP"),
      ...vp8x,
    ],
    pad,
    seed,
  );
}

export function webpLosslessBytes(width: number, height: number) {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  return new Uint8Array([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii("VP8L"),
    5,
    0,
    0,
    0,
    0x2f,
    bits & 0xff,
    (bits >>> 8) & 0xff,
    (bits >>> 16) & 0xff,
    (bits >>> 24) & 0xff,
    0,
    0,
    0,
    0,
  ]);
}

export function webpLossyBytes(width: number, height: number) {
  return new Uint8Array([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii("VP8 "),
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    ...u16le(width),
    ...u16le(height),
    0,
    0,
  ]);
}

/** Lowercase hex SHA-256: an asset's name. */
export function hexOf(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}
