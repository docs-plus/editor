/** Seeds a desktop library with B0's documents, each one compacted snapshot as a saved document is. */
import type { Library } from "@/desktop/storage/engine/library";

import { generateLongDocument, targetBytes } from "./long-document";

/** A small document: what opening any document costs. */
const BASELINE_BYTES = 16 * 1024;

export type Seeded = {
  id: string;
  title: string;
  mib: number;
  blocks: number;
  headings: number;
  stateBytes: number;
};

export function seedLibrary(
  library: Library,
  sizes: readonly number[],
): Seeded[] {
  const docs: Seeded[] = [];
  for (const mib of [0, ...sizes]) {
    const long = generateLongDocument(
      mib === 0 ? BASELINE_BYTES : targetBytes(mib),
    );
    const title = mib === 0 ? "b0-base" : `b0-${mib}m`;
    const { id } = library.createDoc({ title });
    library.load(id, "seed");
    const seq = library.append(id, "seed", {
      origin: "restore",
      update: long.state,
    });
    library.compact(id, "seed", long.state, seq);
    library.close(id, "seed");
    docs.push({
      id,
      title,
      mib,
      blocks: long.blocks,
      headings: long.headings,
      stateBytes: long.state.byteLength,
    });
    console.error(
      `seeded ${title}: ${long.state.byteLength} bytes, ${long.headings} headings, ${long.blocks} blocks`,
    );
  }
  return docs;
}
