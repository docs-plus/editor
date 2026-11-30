/**
 * Soak T16 (plan §9; image store spec §3.2 "Crash cases"): SIGKILL during an
 * asset write, at each write step. After each kill the library reopens on
 * `bun:sqlite` and must hold:
 * - no reference without bytes: every `blobs` row has its complete file,
 *   and every `asset:` ref in the document's stored state is present;
 * - `tmp/` is empty (swept at open);
 * - an orphan file (renamed, no row) goes with the GC sweep after a day;
 * - a provisional row nothing uses is dropped at the next recount and
 *   collected after the grace;
 * - storing the same image again works (dedupe or rewrite).
 *
 * The child stops dead at the step and waits for the kill, so each step is
 * hit exactly, on every run.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import path, { join } from "node:path";

import * as Y from "yjs";

import {
  ASSET_GRACE_MS,
  ASSET_TMP_DIR,
  ASSETS_DIR,
  ORPHAN_FILE_MS,
} from "@/desktop/storage/engine/assets";
import { stateOf } from "@/desktop/storage/engine/content";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { sha256Hex } from "@/lib/assets/hash";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { connOf, holdDoc, TEST_OWNER } from "@/tests/helpers/engine-blob-store";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const CHILD = path.join(import.meta.dir, "fixtures/asset-kill-child.ts");
const ROOT = path.resolve(import.meta.dir, "../../../..");
const DOC = "doc-t16";

/** Every step a put passes, in order, and the append after it. */
const STEPS = [
  "ASSET_TMP",
  "tmp-partial",
  "ASSET_SYNCED",
  "ASSET_RENAMED",
  "ASSET_DIR_SYNCED",
  "ASSET_ROW",
  "APPENDED",
] as const;

async function runUntil(dir: string, seed: number, stop: string) {
  const child = Bun.spawn({
    cmd: [process.execPath, CHILD, dir, DOC, String(seed), stop],
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const decoder = new TextDecoder();
  let seen = "";
  for await (const chunk of child.stdout) {
    seen += decoder.decode(chunk, { stream: true });
    if (seen.split("\n").some((l) => l.split(" ")[0] === stop)) break;
  }
  child.kill("SIGKILL");
  await child.exited;
  if (!seen.split("\n").some((l) => l.split(" ")[0] === stop))
    throw new Error(
      `child never reached ${stop}: ${seen} ${await new Response(child.stderr).text()}`,
    );
  return seen.split("\n").filter(Boolean);
}

function storedRefs(library: Library): string[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, stateOf(library.load(DOC, "check")));
  library.close(DOC, "check");
  return collectAssetRefs(doc);
}

describe("T16: SIGKILL during an asset write", () => {
  let temp: ReturnType<typeof createTempDir>;

  beforeEach(() => {
    temp = createTempDir("tinydocy-t16-");
    const library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    library.shutdown();
  });
  afterEach(() => temp.cleanUp());

  for (const [index, stop] of STEPS.entries()) {
    it(`killed at ${stop}: no reference without bytes, orphans swept`, async () => {
      const seed = 100 + index;
      const bytes = contractImage(seed);
      const hex = await sha256Hex(bytes);
      await runUntil(temp.dir, seed, stop);

      let now = Date.now();
      const library = openTestLibrary(
        temp.dir,
        createNodeHost({ now: () => now }),
      );
      try {
        // tmp/ was swept at open.
        const tmp = join(temp.dir, ASSETS_DIR, ASSET_TMP_DIR);
        expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);

        // No row names bytes that aren't there.
        const db = connOf(library);
        const rows = db.prepare("SELECT hash FROM blobs").all();
        const hashes = rows.map((row) => String(row.hash));
        expect(library.hasAssets(hashes)).toEqual(hashes);
        // No ref in the stored state without bytes.
        const refs = storedRefs(library);
        expect(library.hasAssets(refs)).toEqual(refs);

        const rowWritten = stop === "ASSET_ROW" || stop === "APPENDED";
        expect(hashes).toEqual(rowWritten ? [hex] : []);
        expect(refs).toEqual(stop === "APPENDED" ? [hex] : []);

        // An orphan file (renamed before its row) goes after a day.
        const file = join(temp.dir, ASSETS_DIR, hex.slice(0, 2), hex);
        const renamed = stop === "ASSET_RENAMED" || stop === "ASSET_DIR_SYNCED";
        expect(existsSync(file)).toBe(renamed || rowWritten);
        now = Date.now() + ORPHAN_FILE_MS + 60_000;
        library.gcAssets(now);
        expect(existsSync(file)).toBe(rowWritten);

        // The renderer recounts at the next compaction: a provisional row
        // nothing references is dropped, then collected after the grace.
        holdDoc(library, DOC);
        library.recountAssets(DOC, TEST_OWNER, refs);
        now += ASSET_GRACE_MS;
        library.gcAssets(now);
        expect(existsSync(file)).toBe(stop === "APPENDED");

        // Storing the same image again works.
        const again = library.putAsset(TEST_OWNER, {
          docId: DOC,
          bytes,
          mime: "image/png",
          hex,
          origin: "insert",
        });
        expect(again.hex).toBe(hex);
        expect(library.hasAssets([hex])).toEqual([hex]);
      } finally {
        library.shutdown();
      }
    });
  }
});
