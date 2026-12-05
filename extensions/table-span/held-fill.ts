/**
 * Keeps a fill out of Yjs (#423). `TableSpanGuard` fills a table that
 * arrives ragged from Yjs without writing it, but y-tiptap wrote the
 * editor's document to Yjs with the window's next local edit, fill and
 * all. At 14,000 short rows that write passed the size cap, so Hocus
 * refused it and the editor went read-only; and two windows whose first
 * edits crossed both wrote it, doubling the cells.
 *
 * A held fill is shown and never written: y-tiptap is handed the
 * document with each held table, and each of its filled rows, swapped
 * back for the node it was filled from. A row the user edits is a new
 * node, so it is written whole, its filled cells with it: the only cells
 * of a held fill that reach Yjs, one row at a time. Two windows that edit
 * the same short row before hearing from each other still both write its
 * cells. Hocus fills the table when the document next loads, if its size
 * allows (`lib/table-fill-load.ts`).
 */
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import type { ProsemirrorBinding } from "@tiptap/y-tiptap";

/** Each held table or row, and the node y-tiptap writes in its place. */
const held = new WeakMap<PMNode, PMNode>();

/** Holds `filled`, filled from `raw` (same rows, some longer), out of Yjs. */
export function holdFill(filled: PMNode, raw: PMNode): void {
  held.set(filled, raw);
  for (let i = 0; i < filled.childCount; i += 1) {
    const row = filled.child(i);
    if (row !== raw.child(i)) held.set(row, raw.child(i));
  }
}

/** Each node seen, as written: the same node when nothing in it is held. */
const written = new WeakMap<PMNode, PMNode>();

/**
 * `node` with every held fill in it swapped back. Unchanged nodes are the
 * same objects from one write to the next, so after the first write it
 * rebuilds only the nodes an edit made: one per level down to the edit.
 */
export function writable(node: PMNode): PMNode {
  const raw = held.get(node);
  if (raw) return writable(raw);
  if (node.isTextblock || node.isLeaf) return node;
  let out = written.get(node);
  if (out) return out;
  let children: PMNode[] | null = null;
  node.forEach((child, _, i) => {
    const next = writable(child);
    if (next === child) return;
    children ??= node.children.slice();
    children[i] = next;
  });
  out = children ? node.copy(Fragment.fromArray(children)) : node;
  written.set(node, out);
  return out;
}

const filtered = new WeakSet<ProsemirrorBinding>();

/**
 * Makes `binding` write held fills as their raw nodes, from now on. Only
 * a binding that met a held fill pays for the walk.
 */
export function keepHeldFillsOut(binding: ProsemirrorBinding): void {
  if (filtered.has(binding)) return;
  filtered.add(binding);
  const write = binding._prosemirrorChanged.bind(binding);
  binding._prosemirrorChanged = (doc: PMNode) => write(writable(doc));
}
