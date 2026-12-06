import { expect } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";

import { DocChipNode } from "@/lib/links/doc-chip-node";

import { type CollabEditorFixture, createCollabEditor } from "./collab-editor";

/**
 * Two windows on one server, for the remote inline caret tests (#470,
 * #496): text blocks written as `quick|brown` (`|` a hard break, `@` a
 * smart chip), and every place a caret can map to through a change.
 */

export const CHIP = {
  type: "docChip",
  attrs: { href: "tinydocy://doc/other", label: "Other" },
} as const;

export const SCHEMA = (() => {
  const probe = createCollabEditor({ extensions: [DocChipNode] });
  const { schema } = probe;
  probe.destroy();
  return schema;
})();

/** `quick|brown` → paragraph content: `|` a hard break, `@` a smart chip. */
function inlineContent(text: string): JSONContent[] {
  return text
    .split(/([|@])/)
    .filter(Boolean)
    .map((part) =>
      part === "|"
        ? { type: "hardBreak" }
        : part === "@"
          ? { ...CHIP, attrs: { ...CHIP.attrs } }
          : { type: "text", text: part },
    );
}

export const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  ...(text ? { content: inlineContent(text) } : {}),
});

const TITLE: JSONContent = {
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text: "T" }],
};

/** Windows `twoWindows` opened, until `closeAll`. */
const open: CollabEditorFixture[] = [];

export const closeAll = () => {
  for (const site of open.splice(0)) site.destroy();
};

/** Two windows on one server, holding the title and `blocks`. */
export function twoWindows(blocks: JSONContent[]) {
  const server = prosemirrorJSONToYDoc(
    SCHEMA,
    { type: "doc", content: [TITLE, ...blocks] },
    "default",
  );
  const [a, b] = [0, 1].map(() =>
    createCollabEditor({ server, extensions: [DocChipNode] }),
  );
  open.push(a, b);
  return { a, b };
}

/** Where the body's first text block starts its content. */
export const BODY = 4;

/** A text block's content as `quick|brown` (`|` break, `@` chip). */
export function shape(node: JSONContent): string {
  return (node.content ?? [])
    .map((child) =>
      child.type === "hardBreak"
        ? "|"
        : child.type === "docChip"
          ? "@"
          : (child.text ?? ""),
    )
    .join("");
}

export const bodyShape = (site: CollabEditorFixture, index = 1) =>
  shape(site.editor.state.doc.child(index).toJSON() as JSONContent);

/** Both windows and the server hold the same document. */
export function expectConverged(
  a: CollabEditorFixture,
  b: CollabEditorFixture,
) {
  expect(a.editor.state.doc.toJSON()).toEqual(b.editor.state.doc.toJSON());
  expect(a.server.getXmlFragment("default").toString()).toBe(
    a.fragment.toString(),
  );
  expect(b.fragment.toString()).toBe(a.fragment.toString());
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
}

/**
 * One edit of a text block's shape (`quick|brown`), or of the body's
 * blocks joined by `§` (`quick§brown`): tokens added or removed.
 */
export type ShapeEdit = { insert: string } | { remove: string };

/** The tokens that are not letters: a break, a chip, a block boundary. */
export const NODE = /[|@§]/;

/** The body's blocks as one shape, `§` between blocks (`quick§br|own`). */
export function bodyShapes(doc: ProseMirrorNode): string {
  const out: string[] = [];
  for (let i = 1; i < doc.childCount; i += 1) {
    out.push(shape(doc.child(i).toJSON() as JSONContent));
  }
  return out.join("§");
}

/**
 * A document position as an offset in `bodyShapes`, -1 outside the body's
 * text.
 */
export function bodyOffset(doc: ProseMirrorNode, pos: number): number {
  const $pos = doc.resolve(pos);
  if ($pos.depth !== 1 || $pos.index(0) === 0) return -1;
  let offset = $pos.parentOffset;
  for (let i = 1; i < $pos.index(0); i += 1) {
    offset += doc.child(i).content.size + 1;
  }
  return offset;
}

/** A shape's tokens that are not letters, in order. */
const nodesOf = (tokens: string) => tokens.replace(/[^|@§]/g, "");

/**
 * Every position the caret at `caret` in `start` can map to when `edits`
 * (in order) go anywhere, with any letters around the same nodes and block
 * boundaries, that gives the same `end`:
 * Yjs sees the result, not what was typed, so in `abab` typing `ab` after
 * the first `ab` reads as typing `ba` after its `a`; in a run of one letter
 * an edit reads as before or after the caret alike, and an insert at the
 * caret as either side of it.
 */
export function readings(
  start: string,
  end: string,
  caret: number,
  edits: ShapeEdit[],
): number[] {
  const out = new Set<number>();
  // Tokens the edits from `index` on still add or remove.
  const left = edits.map((_, index) =>
    edits
      .slice(index)
      .reduce(
        (sum, edit) =>
          sum + ("insert" in edit ? edit.insert : edit.remove).length,
        0,
      ),
  );
  const seen = new Set<string>();
  const walk = (text: string, carets: number[], index: number) => {
    if (index === edits.length) {
      if (text === end) for (const c of carets) out.add(c);
      return;
    }
    // Each state once, and only while the edits left can still reach `end`.
    const key = `${index}:${carets.join(",")}:${text}`;
    if (seen.has(key) || indelDistance(text, end) > left[index]) return;
    seen.add(key);
    const edit = edits[index];
    const tokens = "insert" in edit ? edit.insert : edit.remove;
    const n = tokens.length;
    const nodes = nodesOf(tokens);
    const typed = new Set<string>();
    if ("insert" in edit) {
      typed.add(edit.insert);
      for (let i = 0; i + n <= end.length; i += 1) {
        if (nodesOf(end.slice(i, i + n)) === nodes) {
          typed.add(end.slice(i, i + n));
        }
      }
    }
    for (let at = 0; at <= text.length; at += 1) {
      for (const insert of typed) {
        walk(
          text.slice(0, at) + insert + text.slice(at),
          carets.flatMap((c) => (c < at ? [c] : c > at ? [c + n] : [c, c + n])),
          index + 1,
        );
      }
      const removed = text.slice(at, at + n);
      if (
        "remove" in edit &&
        removed.length === n &&
        nodesOf(removed) === nodes
      ) {
        walk(
          text.slice(0, at) + text.slice(at + n),
          carets.map((c) => (c <= at ? c : c >= at + n ? c - n : at)),
          index + 1,
        );
      }
    }
  };
  walk(start, [caret], 0);
  return [...out].sort((x, y) => x - y);
}

/** Tokens added plus tokens removed to turn `x` into `y` (no substitutions). */
function indelDistance(x: string, y: string): number {
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= y.length; j += 1) {
      next.push(
        x[i - 1] === y[j - 1] ? row[j - 1] : Math.min(row[j], next[j - 1]) + 1,
      );
    }
    row = next;
  }
  return row[y.length];
}
