/**
 * Soak T16's child (P2.6b): opens the library on `bun:sqlite`, stores one
 * image for a document and appends the image node that references it, as
 * the renderer does after `asset.put` answers. It prints each write step
 * (`ASSET_TMP`, `ASSET_SYNCED`, `ASSET_RENAMED`, `ASSET_DIR_SYNCED`,
 * `ASSET_ROW`, `APPENDED`) and, at the step named by `--stop`, stops dead
 * and waits to be SIGKILLed, so the kill lands exactly there. `tmp-partial`
 * stops halfway through writing the temp file.
 *
 *   bun asset-kill-child.ts <dir> <docId> <seed> <stop>
 */
import { openSync, writeSync } from "node:fs";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { contractImage } from "@/tests/helpers/blob-store-contract";

const [dir, docId, seed, stop] = process.argv.slice(2);
const OWNER = "w1";

/** Blocks this thread for good: the parent kills the process here. */
function hang(): never {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (;;) Atomics.wait(cell, 0, 0);
}

const line = (text: string) => {
  writeSync(1, `${text}\n`);
  if (text.split(" ")[0] === stop) hang();
};

const host = createNodeHost({
  writeFileDurable(path, bytes) {
    if (stop !== "tmp-partial") {
      createNodeHost().writeFileDurable(path, bytes);
      return;
    }
    const fd = openSync(path, "wx", 0o600);
    writeSync(fd, bytes, 0, bytes.byteLength >> 1);
    writeSync(1, "tmp-partial\n");
    hang();
  },
});

const library = Library.open({
  dir,
  host,
  openSqlite: openBunSqlite,
  fullfsync: false,
  trace: line,
});
library.load(docId, OWNER);
const bytes = contractImage(Number(seed));
const { hex } = library.putAsset(OWNER, {
  docId,
  bytes,
  mime: "image/png",
  hex: await sha256Hex(bytes),
  origin: "insert",
});

// The node goes in only after the put answered (spec §3.2 step 4).
const doc = new Y.Doc();
const image = new Y.XmlElement("image");
image.setAttribute("src", formatAssetRef(hex));
doc.getXmlFragment("default").insert(0, [image]);
library.append(docId, OWNER, {
  origin: "local",
  update: Y.encodeStateAsUpdate(doc),
});
line("APPENDED");
library.shutdown();
line("DONE");
