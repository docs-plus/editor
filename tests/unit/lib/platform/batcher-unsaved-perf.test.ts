/**
 * `Batcher.unsaved()` runs in `pagehide` (the unload journal, #479), so it
 * must stay quick however many edits pile up behind failing saves: past
 * the byte or part cap it refuses before merging, which is superlinear
 * (20,000 parts take over a second).
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { Batcher, UNSAVED_MAX_PARTS } from "@/lib/platform/batcher";
import {
  MemoryDocLibrary,
  MemoryDocStore,
} from "@/lib/platform/memory-doc-store";
import { FakeClock } from "@/tests/helpers/platform-fakes";
import { budget } from "@/tests/helpers/time-budget";

async function batcherWith(parts: number): Promise<Batcher> {
  const store = new MemoryDocStore({ library: new MemoryDocLibrary() });
  const loaded = await store.load("doc");
  // The fake clock never fires: every push stays queued in one batch.
  const batcher = new Batcher({
    store,
    docId: "doc",
    clock: new FakeClock(),
    loaded,
  });
  const source = new Y.Doc();
  source.on("update", (update: Uint8Array) => batcher.push("local", update));
  const text = source.getText("t");
  for (let i = 0; i < parts; i++) text.insert(text.length, "x");
  return batcher;
}

describe("Batcher unsaved: pagehide stays quick", () => {
  it("refuses 20,000 queued parts without merging them", async () => {
    const batcher = await batcherWith(20_000);
    const started = performance.now();
    expect(batcher.unsaved(Number.POSITIVE_INFINITY)).toBeNull();
    expect(batcher.unsaved(10)).toBeNull();
    expect(performance.now() - started).toBeLessThan(budget(50));
  });

  it("still merges up to the part cap", async () => {
    const batcher = await batcherWith(UNSAVED_MAX_PARTS);
    const merged = batcher.unsaved(Number.POSITIVE_INFINITY);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, merged as Uint8Array);
    expect(doc.getText("t").length).toBe(UNSAVED_MAX_PARTS);
  });
});
