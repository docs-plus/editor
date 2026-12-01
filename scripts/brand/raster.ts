/**
 * Raster helpers for `scripts/brand-assets.ts`: SVG → PNG through
 * next/og's bundled resvg (WASM, so the pixels match on every OS), a
 * minimal PNG decoder for the drift check, and the ICO packer and parser
 * (brand design §2.5: "a 6-byte header plus 16-byte entries", no new
 * dependency).
 */
import { inflateSync } from "node:zlib";

import { ImageResponse } from "next/og";
import { createElement } from "react";

import { type MarkArt, markDataUri } from "@/lib/brand/mark";

/** Renders a mark at `size` × `size` pixels. */
export async function renderPng(art: MarkArt, size: number): Promise<Buffer> {
  const image = createElement("img", {
    src: markDataUri(art, size),
    width: size,
    height: size,
    alt: "",
  });
  const response = new ImageResponse(image, { width: size, height: size });
  return Buffer.from(await response.arrayBuffer());
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export type DecodedPng = { width: number; height: number; rgba: Buffer };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decodes an 8-bit RGBA, non-interlaced PNG (what resvg writes). Anything
 * else throws: the check must never compare pixels it can't read.
 */
export function decodePng(png: Buffer): DecodedPng {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Not a PNG");
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, colour, , , interlace] = data.subarray(8, 13);
      if (depth !== 8 || colour !== 6 || interlace !== 0)
        throw new Error("Only 8-bit RGBA non-interlaced PNGs are supported");
    } else if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? (rgba[y * stride + x - 4] ?? 0) : 0;
      const b = y > 0 ? (rgba[(y - 1) * stride + x] ?? 0) : 0;
      const c = x >= 4 && y > 0 ? (rgba[(y - 1) * stride + x - 4] ?? 0) : 0;
      const value = line[x] ?? 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? (a + b) >> 1
                : paeth(a, b, c);
      rgba[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return { width, height, rgba };
}

const ICO_HEADER = 6;
const ICO_ENTRY = 16;

/** An ICO file of PNG frames (every Windows since Vista and every browser). */
export function packIco(pngs: readonly Buffer[]): Buffer {
  const header = Buffer.alloc(ICO_HEADER);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = ICO_HEADER + ICO_ENTRY * pngs.length;
  const entries = pngs.map((png) => {
    const { width, height } = decodePng(png);
    const entry = Buffer.alloc(ICO_ENTRY);
    entry.writeUInt8(width >= 256 ? 0 : width, 0);
    entry.writeUInt8(height >= 256 ? 0 : height, 1);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pngs]);
}

/** The PNG frames of an ICO file, in directory order. */
export function parseIco(ico: Buffer): Buffer[] {
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1)
    throw new Error("Not an ICO file");
  const count = ico.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => {
    const entry = ICO_HEADER + ICO_ENTRY * i;
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    return ico.subarray(offset, offset + length);
  });
}
