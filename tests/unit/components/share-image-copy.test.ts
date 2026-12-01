/**
 * P4.4d copy: the consent sheet's image pre-check lines, and the
 * placeholder a live document's missing image shows (image store spec §7).
 */
import { describe, expect, test } from "bun:test";

import { imageLines } from "@/components/desktop/consent/consent-root";
import {
  imageCount,
  uploadingImages,
} from "@/components/desktop/share/share-control";
import type { ConsentImages } from "@/desktop/shared/ipc-contract";
import {
  ASSET_IMAGE_COPY,
  missingCopy,
  placeholderTone,
} from "@/extensions/hyper-multimedia/asset-image-view";

const BASE: ConsentImages = {
  count: 12,
  bytes: 8_400_000,
  missing: 0,
  overLimit: 0,
  mode: "on",
  maxAssetBytes: 2_097_152,
  maxShareAssetBytes: 26_214_400,
  maxShareAssets: 300,
};

describe("the pre-check sheet", () => {
  test("says what goes up, or nothing without images", () => {
    expect(imageLines(null)).toEqual({
      summary: null,
      blocked: null,
      missing: null,
    });
    expect(imageLines({ ...BASE, count: 0 }).summary).toBeNull();
    expect(imageLines(BASE)).toEqual({
      summary: "12 images, 8.4 MB, upload before the link appears.",
      blocked: null,
      missing: null,
    });
  });

  test("asks to share without the images this computer lacks", () => {
    const lines = imageLines({ ...BASE, missing: 3 });
    expect(lines.missing).toBe(
      "3 images aren't on this computer. Share without them? Collaborators will see a placeholder.",
    );
    expect(lines.summary).toStartWith("9 images");
    expect(imageLines({ ...BASE, count: 1, missing: 1 }).missing).toStartWith(
      "1 image isn't on this computer. Share without it?",
    );
  });

  test("says why the server would refuse", () => {
    expect(imageLines({ ...BASE, bytes: 32_000_000 }).blocked).toBe(
      "This document's images (32 MB) are over the 26.2 MB limit for live documents. Remove some images, then share again.",
    );
    expect(imageLines({ ...BASE, maxShareAssets: 10 }).blocked).toContain(
      "12 images, over the limit of 10",
    );
    expect(imageLines({ ...BASE, overLimit: 1 }).blocked).toContain(
      "1 image is larger than the server's 2.1 MB limit",
    );
    expect(imageLines({ ...BASE, mode: "off" }).blocked).toContain(
      "isn't taking images",
    );
  });
});

describe("progress and placeholders", () => {
  test("the chip's progress", () => {
    expect(uploadingImages({ done: 4, total: 12 })).toBe(
      "Uploading images: 4 of 12",
    );
    expect(imageCount({ done: 4, total: 12 })).toBe("4/12");
  });

  test("each reason has the spec's copy; unknown is missing", () => {
    expect(missingCopy(null)).toBe(ASSET_IMAGE_COPY.missing);
    expect(missingCopy("not_uploaded")).toContain("hasn't been shared yet");
    expect(missingCopy("offline")).toContain("not downloaded yet");
    expect(missingCopy("removed")).toContain("server operator");
    expect(missingCopy("ended")).toContain("before sharing ended");
    expect(missingCopy("invalid")).toContain("couldn't be verified");
  });

  test("passing states are quiet; only what won't change by itself is an error (#343 review)", () => {
    expect(placeholderTone("pending")).toBe("loading");
    expect(placeholderTone("not_uploaded")).toBe("waiting");
    expect(placeholderTone("offline")).toBe("waiting");
    for (const reason of [
      "removed",
      "ended",
      "invalid",
      "unshared",
      null,
    ] as const)
      expect(placeholderTone(reason)).toBe("error");
    expect(missingCopy("pending")).toBe(ASSET_IMAGE_COPY.loading);
  });
});
