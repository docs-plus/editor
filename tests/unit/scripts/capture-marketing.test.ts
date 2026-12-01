/**
 * The `/download` screenshots (brand design §3.4, §4.7, B8): every shot in
 * the list exists as a 2× PNG master in light and dark, small enough to
 * serve, with alt text. `bun scripts/capture-marketing.ts` writes them.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { MARKETING_SHOTS, PENDING_SHOTS } from "@/app/download/_media/shots";
import { expectedFiles, pngSize } from "@/scripts/capture-marketing";

const MEDIA = join(import.meta.dir, "../../../app/download/_media");

describe("pngSize", () => {
  test("reads the IHDR size and refuses anything else", () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer);
    view.setUint32(16, 2560);
    view.setUint32(20, 1600);
    expect(pngSize(png)).toEqual({ width: 2560, height: 1600 });
    expect(() => pngSize(new Uint8Array(24))).toThrow("not a PNG");
  });
});

describe("the committed masters", () => {
  test.each(expectedFiles())("%s is a 2× PNG under 300 KB", (file) => {
    const path = join(MEDIA, file);
    expect(existsSync(path)).toBe(true);
    const { width, height } = pngSize(new Uint8Array(readFileSync(path)));
    // 2×: at least a 640 CSS px wide window, never a 1× capture.
    expect(width).toBeGreaterThanOrEqual(1280);
    expect(height).toBeGreaterThan(0);
    expect(statSync(path).size).toBeLessThan(300 * 1024);
  });

  test("every shot has alt text that describes it, and the gaps are named", () => {
    for (const shot of MARKETING_SHOTS) {
      expect(shot.alt.length).toBeGreaterThan(40);
      expect(shot.alt).not.toMatch(/screenshot|image of/i);
    }
    expect(PENDING_SHOTS).toHaveLength(3);
  });
});
