/**
 * Share asset checks 8–10 (image store design §4.2): the real type from
 * magic bytes, dimensions from the header alone, and JPEG Exif. Anything
 * that isn't one of the four raster types is null.
 */
import { describe, expect, it } from "bun:test";

import { sniffImage } from "@/lib/sharing/image-sniff";
import { buildPng, buildWebp } from "@/tests/helpers/image-bytes";
import {
  gifBytes,
  jpegBytes,
  pngBytes,
  webpBytes,
  webpLosslessBytes,
  webpLossyBytes,
} from "@/tests/helpers/share-asset-images";

const text = (value: string) => new TextEncoder().encode(value);

describe("sniffImage", () => {
  it("reads each type and its size from the header", () => {
    expect(sniffImage(pngBytes(640, 480))).toEqual({
      type: "image/png",
      width: 640,
      height: 480,
      exif: false,
    });
    expect(sniffImage(gifBytes(32, 16))).toMatchObject({
      type: "image/gif",
      width: 32,
      height: 16,
    });
    expect(sniffImage(jpegBytes(1024, 768))).toEqual({
      type: "image/jpeg",
      width: 1024,
      height: 768,
      exif: false,
    });
    expect(sniffImage(webpBytes(300, 200))).toMatchObject({
      type: "image/webp",
      width: 300,
      height: 200,
    });
    expect(sniffImage(webpLosslessBytes(16_384, 2))).toMatchObject({
      type: "image/webp",
      width: 16_384,
      height: 2,
    });
    expect(sniffImage(webpLossyBytes(120, 90))).toMatchObject({
      type: "image/webp",
      width: 120,
      height: 90,
    });
  });

  it("reads the real fixture files the image tests use", () => {
    expect(sniffImage(buildPng([]))).toMatchObject({
      type: "image/png",
      width: 2,
      height: 1,
    });
    expect(sniffImage(buildWebp({}))).toMatchObject({
      type: "image/webp",
      width: 1,
      height: 1,
    });
  });

  it("finds an Exif APP1 segment in a JPEG", () => {
    expect(sniffImage(jpegBytes(10, 10, { exif: true }))?.exif).toBe(true);
  });

  it("refuses SVG, HTML, PDF, text and empty input", () => {
    for (const bytes of [
      text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      text("<!doctype html><script>alert(1)</script>"),
      text("%PDF-1.7"),
      text("GIF8"),
      new Uint8Array(0),
      new Uint8Array([0x89, 0x50, 0x4e]),
    ])
      expect(sniffImage(bytes)).toBeNull();
  });

  it("a truncated or looping header gives no size, never hangs", () => {
    expect(sniffImage(pngBytes(10, 10).subarray(0, 20))).toMatchObject({
      width: null,
    });
    // A segment length of 0 or 1 would loop forever if trusted.
    expect(
      sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00])),
    ).toMatchObject({ type: "image/jpeg", width: null });
    const junk = new Uint8Array(4096).fill(0xff);
    junk.set([0xff, 0xd8], 0);
    expect(sniffImage(junk)).toMatchObject({ type: "image/jpeg", width: null });
  });
});
