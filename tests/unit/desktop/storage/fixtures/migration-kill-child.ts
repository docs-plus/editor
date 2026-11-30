/**
 * Soak T17's child (P2.6c): opens the library on `bun:sqlite`, loads a
 * document with inline images and runs the inline-image migration through
 * the engine's store, appending its one update as the batcher would, then
 * recounts from that stored state as the next compaction would. It prints
 * `PUT <n>` after each durable put, `TRANSACTED` once the edit is made,
 * `APPENDED` once it is stored and `RECOUNTED` after the recount; at the
 * step named by `--stop` it stops dead and waits to be SIGKILLed.
 *
 *   bun migration-kill-child.ts <dir> <docId> <stop>
 */
import { writeSync } from "node:fs";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { stateOf } from "@/desktop/storage/engine/content";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { migrateInlineImages } from "@/lib/assets/inline-image-migration";
import { engineBlobStore, TEST_OWNER } from "@/tests/helpers/engine-blob-store";

const [dir, docId, stop] = process.argv.slice(2);

function hang(): never {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (;;) Atomics.wait(cell, 0, 0);
}

const line = (text: string) => {
  writeSync(1, `${text}\n`);
  if (text === stop) hang();
};

const library = Library.open({
  dir,
  host: createNodeHost(),
  openSqlite: openBunSqlite,
  fullfsync: false,
});
const doc = new Y.Doc();
Y.applyUpdate(doc, stateOf(library.load(docId, TEST_OWNER)));

const store = engineBlobStore(library);
const put = store.put.bind(store);
let puts = 0;
store.put = async (...args) => {
  const stored = await put(...args);
  line(`PUT ${++puts}`);
  return stored;
};
doc.on("update", (update: Uint8Array) => {
  line("TRANSACTED");
  library.append(docId, TEST_OWNER, { origin: "migration", update });
  line("APPENDED");
});

await migrateInlineImages(doc, { docId, store, canWrite: () => true });
// The edit is stored (appended above): a stored-state recount, as the
// next compaction makes, turns its refs into current rows.
await store.recount(docId, collectAssetRefs(doc));
line("RECOUNTED");
library.shutdown();
line("DONE");
