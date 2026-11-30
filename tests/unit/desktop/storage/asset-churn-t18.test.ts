/**
 * Soak T18 (plan §9; image store spec §3.4, R8): a year of image churn on
 * the engine, with real files and a fake clock. Each simulated day, five
 * documents insert new images, paste ones they already have, remove some,
 * compact (recount), sometimes restore from a daily copy or get purged;
 * the idle GC runs once a day. Checked every day:
 * - every hash a current state or a daily copy younger than 7 days
 *   references has its bytes (nothing a restore needs is ever collected);
 * - a hash no document references any more is gone within the grace
 *   (30 days, plus the day the daily GC may wait);
 * and at the end, the asset folder holds exactly the rows' files and bytes.
 *
 * Backups' own `assets/` GC (the other half of T18) arrives with P2.9b+,
 * which writes backups with images.
 */
import { describe, expect, it } from "bun:test";
import { closeSync, openSync, readdirSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";

import { ASSETS_DIR } from "@/desktop/storage/engine/assets";
import { createNodeHost } from "@/desktop/storage/node-host";
import { sha256Hex } from "@/lib/assets/hash";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { holdDoc, TEST_OWNER } from "@/tests/helpers/engine-blob-store";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const DAY = 24 * 60 * 60 * 1000;
const DAYS = 365;
const DOCS = ["d1", "d2", "d3", "d4", "d5"];

/** mulberry32, so a failing year replays. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function folderFiles(root: string): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  for (const shard of readdirSync(root)) {
    if (!/^[0-9a-f]{2}$/.test(shard)) continue;
    for (const name of readdirSync(join(root, shard))) {
      count += 1;
      bytes += statSync(join(root, shard, name)).size;
    }
  }
  return { count, bytes };
}

describe("T18: a year of image churn", () => {
  it("keeps every needed blob, collects the rest within the grace", async () => {
    const temp = createTempDir("tinydocy-t18-");
    let now = Date.UTC(2026, 0, 1, 9);
    // Growth, not durability: skip the fsyncs (T16 covers those).
    const host = createNodeHost({
      now: () => now,
      writeFileDurable(path, bytes) {
        const fd = openSync(path, "wx", 0o600);
        try {
          writeSync(fd, bytes);
        } finally {
          closeSync(fd);
        }
      },
      syncDir() {},
    });
    const library = openTestLibrary(temp.dir, host, { idleMs: 0 });
    const random = prng(18);
    const states = new Map(DOCS.map((d) => [d, new Set<string>()]));
    const copies: Array<{ at: number; states: Map<string, Set<string>> }> = [];
    /** Hash → when no current state referenced it any more. */
    const unreferencedSince = new Map<string, number>();
    const bytesOf = new Map<string, Uint8Array>();
    let next = 0;
    let maxBlobs = 0;

    const put = async (docId: string, bytes: Uint8Array) => {
      holdDoc(library, docId);
      return library.putAsset(TEST_OWNER, {
        docId,
        bytes,
        mime: "image/png",
        hex: await sha256Hex(bytes),
        origin: "insert",
      }).hex;
    };

    try {
      for (let day = 0; day < DAYS; day++) {
        for (const docId of DOCS) {
          const state = states.get(docId) ?? new Set<string>();
          const inserts = Math.floor(random() * 3);
          for (let i = 0; i < inserts; i++) {
            const known = [...bytesOf.keys()];
            const pick = known[Math.floor(random() * known.length)];
            if (pick && random() < 0.25) {
              // Paste an image this library still has.
              const hex = pick;
              await put(docId, bytesOf.get(hex) as Uint8Array);
              // A put is a fresh provisional row: its grace starts again.
              unreferencedSince.delete(hex);
              state.add(hex);
            } else {
              const bytes = contractImage(next++);
              const hex = await put(docId, bytes);
              bytesOf.set(hex, bytes);
              state.add(hex);
            }
          }
          if (state.size > 0 && random() < 0.5) {
            const gone = [...state][Math.floor(random() * state.size)];
            state.delete(gone);
          }
          if (random() < 0.05) {
            // Restore from a daily copy younger than 7 days.
            const fresh = copies.filter((c) => now - c.at < 7 * DAY);
            if (fresh.length > 0) {
              const copy = fresh[Math.floor(random() * fresh.length)];
              const restored = new Set(copy.states.get(docId));
              expect(library.hasAssets([...restored]).sort()).toEqual(
                [...restored].sort(),
              );
              state.clear();
              for (const hex of restored) state.add(hex);
            }
          }
          if (random() < 0.01) state.clear(); // purged: recount to nothing
          states.set(docId, state);
          holdDoc(library, docId);
          library.recountAssets(docId, TEST_OWNER, [...state]);
        }

        const referenced = new Set<string>();
        for (const state of states.values())
          for (const hex of state) referenced.add(hex);
        for (const hex of bytesOf.keys()) {
          if (referenced.has(hex)) unreferencedSince.delete(hex);
          else if (!unreferencedSince.has(hex)) unreferencedSince.set(hex, now);
        }
        copies.push({
          at: now,
          states: new Map([...states].map(([d, s]) => [d, new Set(s)])),
        });
        while (copies.length > 7) copies.shift();

        now += DAY;
        for (;;) {
          const pass = library.collectAssetsWhenIdle();
          if (!pass?.more) break;
        }

        // Everything a current state or a fresh daily copy needs is there.
        const needed = new Set(referenced);
        for (const copy of copies)
          if (now - copy.at < 7 * DAY)
            for (const state of copy.states.values())
              for (const hex of state) needed.add(hex);
        expect(library.hasAssets([...needed]).length).toBe(needed.size);
        // Nothing unreferenced outlives the grace by more than a day.
        for (const [hex, since] of unreferencedSince) {
          if (now - since <= 31 * DAY) continue;
          expect(library.hasAssets([hex])).toEqual([]);
          // Collected: nothing can paste it any more.
          unreferencedSince.delete(hex);
          bytesOf.delete(hex);
        }
        maxBlobs = Math.max(maxBlobs, library.assetTotals().count);
      }

      const totals = library.assetTotals();
      expect(folderFiles(join(temp.dir, ASSETS_DIR))).toEqual(totals);
      // The folder tracks the live set plus about a month of drops, not
      // everything ever inserted.
      expect(next).toBeGreaterThan(1000);
      expect(maxBlobs).toBeLessThan(next / 3);
    } finally {
      library.shutdown();
      temp.cleanUp();
    }
  }, 60_000);
});
