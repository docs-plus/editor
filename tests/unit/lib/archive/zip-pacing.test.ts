/**
 * The zip reader never holds the page's thread for long (review of #260):
 * the longest gap between timer ticks while reading stays bounded for the
 * shapes that used to stall it. Wall-clock bounds, so this file runs
 * serially (`scripts/unit-tests.ts`), with a generous `budget()`.
 */
import { describe, expect, it } from "bun:test";

import { readZipEntries, ZIP_IMPORT_LIMITS } from "@/lib/archive/zip";
import { rawZip } from "@/tests/helpers/raw-zip";
import { budget } from "@/tests/helpers/time-budget";

/** Reads `zip` while a 1 ms timer measures the longest gap between its ticks. */
async function longestStall(
  zip: Uint8Array,
  limits = ZIP_IMPORT_LIMITS,
): Promise<{ stall: number; entries: number }> {
  let last = performance.now();
  let stall = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - last);
    last = now;
  }, 1);
  let entries = 0;
  try {
    for await (const _entry of readZipEntries(zip, limits)) entries += 1;
  } finally {
    clearInterval(timer);
  }
  return { stall: Math.max(stall, performance.now() - last), entries };
}

const BOUND = budget(150);

describe("zip reader pacing", () => {
  it("inflates a maximally compressed 32 MiB entry in short steps", async () => {
    const zip = rawZip([
      { name: "big.tinydoc", content: new Uint8Array(32 * 1024 * 1024) },
    ]);
    const { stall, entries } = await longestStall(zip, {
      ...ZIP_IMPORT_LIMITS,
      maxRatio: 2000,
    });
    expect(entries).toBe(1);
    expect(stall).toBeLessThan(BOUND);
  });

  it("reads a 60,000-entry directory of long names in short steps", async () => {
    const zip = rawZip(
      Array.from({ length: 60_000 }, (_, n) => ({
        name: `d/${"x".repeat(200)}-${n}/`,
        content: new Uint8Array(0),
        method: 0 as const,
      })),
    );
    const { stall } = await longestStall(zip);
    expect(stall).toBeLessThan(BOUND);
  });

  it("walks 60,000 empty entries in short steps", async () => {
    const zip = rawZip(
      Array.from({ length: 60_000 }, (_, n) => ({
        name: `e${n}.md`,
        content: new Uint8Array(0),
        method: 0 as const,
      })),
    );
    const { stall, entries } = await longestStall(zip);
    expect(entries).toBe(60_000);
    expect(stall).toBeLessThan(BOUND);
  });
});
