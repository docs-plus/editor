/**
 * How much a document's stored state grows from paste-and-clear cycles
 * (#431), and what that growth is made of.
 *
 * Replays the cycles the way the editor writes them: y-tiptap's
 * `updateYFragment` (what the sync plugin runs on every ProseMirror
 * change) on a `Y.Doc` with `gc` on, as Hocuspocus runs its documents.
 * After each run it splits the encoded state (what the document guard
 * counts and persistence stores) into live content, deleted items kept as
 * tombstones, collected (GC) ranges and the delete set.
 *
 *   bun scripts/measure-paste-clear-growth.ts [cycles]
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { documentOnlyState } from "@/lib/comments/copies";
import {
  DOCUMENT_FRAGMENT,
  getHeadlessSchema,
} from "@/lib/headless/headless-schema";

const cycles = Number(process.argv[2] ?? 10);
const schema = getHeadlessSchema();

type Breakdown = {
  total: number;
  live: number;
  deleteSet: number;
  liveItems: number;
  deletedItems: number;
  gcRanges: number;
};

/** Splits `doc`'s encoded state into what keeps it at its size. */
function breakdown(doc: Y.Doc): Breakdown {
  const state = Y.encodeStateAsUpdate(doc);
  const { structs } = Y.decodeUpdate(state);
  let liveItems = 0;
  let deletedItems = 0;
  let gcRanges = 0;
  for (const struct of structs) {
    if (struct instanceof Y.GC) gcRanges++;
    else if (struct instanceof Y.Item) {
      if (struct.content instanceof Y.ContentDeleted) deletedItems++;
      else liveItems++;
    }
  }
  // Against its own state vector, an update carries no structs: only the
  // whole delete set.
  const deleteSet = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc));
  return {
    total: state.byteLength,
    live: documentOnlyState(doc).byteLength,
    deleteSet: deleteSet.byteLength,
    liveItems,
    deletedItems,
    gcRanges,
  };
}

const text = (value: string, marks: string[] = []) =>
  schema.text(
    value,
    marks.map((name) => schema.marks[name].create()),
  );

const heading = schema.nodes.heading.create({ level: 1 }, text("Paste"));

/** The reset document: a title and an empty paragraph. */
const reset = schema.nodes.doc.create(null, [
  heading,
  schema.nodes.paragraph.create(),
]);

/** A plain-text paste of `lines` one-line paragraphs, as ⌘⇧V lands it. */
function plainPaste(lines: number, line: string): PMNode {
  const body = Array.from({ length: lines }, () =>
    schema.nodes.paragraph.create(null, text(line)),
  );
  return schema.nodes.doc.create(null, [heading, ...body]);
}

/** The same paste with bold and italic runs (marks become format items). */
function formattedPaste(lines: number, line: string): PMNode {
  const body = Array.from({ length: lines }, () =>
    schema.nodes.paragraph.create(null, [
      text(line, ["bold"]),
      text(" and "),
      text(line, ["italic"]),
    ]),
  );
  return schema.nodes.doc.create(null, [heading, ...body]);
}

function write(doc: Y.Doc, node: PMNode): void {
  doc.transact(() => {
    updateYFragment(doc, doc.getXmlFragment(DOCUMENT_FRAGMENT), node, {
      mapping: new Map(),
      isOMark: new Map(),
    });
  });
}

const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;

function run(name: string, paste: PMNode): void {
  const doc = new Y.Doc({ gc: true });
  write(doc, reset);
  const start = breakdown(doc);
  const pasted = (() => {
    write(doc, paste);
    const sized = breakdown(doc);
    write(doc, reset);
    return sized;
  })();
  for (let cycle = 1; cycle < cycles; cycle++) {
    write(doc, paste);
    write(doc, reset);
  }
  const end = breakdown(doc);
  const perCycle = (end.total - start.total) / cycles;
  console.log(`\n${name}, ${cycles} cycles`);
  console.log(`  one paste, live:          ${kib(pasted.live)}`);
  console.log(`  stored after the cycles:  ${kib(end.total)}`);
  console.log(`  of which live content:    ${kib(end.live)}`);
  console.log(`  of which the delete set:  ${end.deleteSet} B`);
  console.log(
    `  structs: ${end.liveItems} live, ${end.deletedItems} deleted items, ${end.gcRanges} GC ranges`,
  );
  console.log(
    `  growth per cycle:         ${kib(perCycle)} (${((perCycle / pasted.live) * 100).toFixed(0)}% of the paste)`,
  );
  doc.destroy();
}

// The e2e sequence's shapes, at 8 KiB of text.
run("8 KiB as 2,730 one-word paragraphs ('a\\n\\n')", plainPaste(2730, "a"));
run(
  "8 KiB as 64 paragraphs of 128 characters",
  plainPaste(64, "a".repeat(128)),
);
run("8 KiB, 64 lines with bold and italic", formattedPaste(64, "a".repeat(60)));
