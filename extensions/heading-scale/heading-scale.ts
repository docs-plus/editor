/**
 * HeadingScale — dynamic heading sizing based on rank within H1-delimited sections.
 *
 * Instead of fixed font-sizes per HTML level (H1=20pt, H2=16pt, ...),
 * this extension sizes headings by their **rank** among the distinct levels
 * present in each section. A section is defined as an H1 and every heading
 * below it until the next H1.
 *
 * Example — two sections with different level combinations:
 *
 *   Section A: H1 → H2 → H4        (3 distinct ranks → 20pt, 16pt, 12pt)
 *   Section B: H1 → H3 → H5        (3 distinct ranks → 20pt, 16pt, 12pt)
 *
 * Both get identical visual sizing because they share the same rank count,
 * even though the underlying HTML levels differ.
 *
 * How it works:
 *   1. A ProseMirror plugin scans top-level heading nodes on doc changes.
 *   2. Headings are grouped into sections (each H1 starts a new section).
 *   3. Within each section, distinct levels are sorted and assigned 0-based ranks.
 *   4. Sizes are interpolated: size = MAX - rank * (MAX - MIN) / (totalRanks - 1)
 *   5. The level→size map that covers the most headings goes on the editor
 *      root as `--hd-l1`…`--hd-l6` (the `attributes` prop). Only a heading
 *      whose section gives its level another size gets a `Decoration.node()`
 *      with its own `--hd-size`; in a document with one title section that
 *      is none.
 *   6. The SCSS rule for top-level headings,
 *      `font-size: var(--hd-size, var(--hd-lN, fallback))`, picks up the
 *      value; nested headings (inside blockquotes, lists) keep their
 *      default sizes, as before.
 *
 * Performance: why not one node decoration per heading. On every update the
 * view asks the decoration set for each top-level child's decorations, and
 * `DecorationSet.forChild` scans the root set's whole `local` array each
 * time, where node decorations on top-level nodes live. So per-heading
 * decorations cost blocks × headings per keystroke: 18,202 × 5,373 at
 * 8 MiB, about 140 ms a key (spike B0, LD1). Exceptions keep that array
 * short. Content-only edits (typing, backspace within a block) map the
 * exceptions with `DecorationSet.map()`; structural changes (splits, joins,
 * moves, heading insertions) trigger a full O(N) rebuild. The safety check
 * (`canMapDecorations`) validates that a step doesn't cross node boundaries
 * or change document structure before allowing the fast path.
 */

import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { canMapDecorations } from "../shared";

/** Interpolation bounds (in pt) for the largest and smallest heading rank. */
const MAX_SIZE = 20;
const MIN_SIZE = 12;

export const headingScalePluginKey = new PluginKey<HeadingScaleState>(
  "headingScale",
);

type HeadingEntry = { pos: number; level: number; nodeSize: number };

/** The plugin state: the root's common sizes and the headings that differ. */
export type HeadingScaleState = {
  /** `--hd-l1: …; --hd-l2: …` for the editor root ("" with no headings). */
  rootStyle: string;
  /** `Decoration.node()`s with `--hd-size`, only where a section differs. */
  decorations: DecorationSet;
};

const EMPTY: HeadingScaleState = {
  rootStyle: "",
  decorations: DecorationSet.empty,
};

/** A size in twelfths of `--hd-unit` (default 1em: the host's text size). */
function sizeValue(size: number): string {
  // A host that sets `--hd-unit` to 16px gets the old pt sizes exactly
  // (TinyDocy's `classic`).
  return `calc(${Number(size.toFixed(2))} * var(--hd-unit, 1em) / 12)`;
}

/** Each section's level → size value (CSS), in section order. */
function sectionSizes(headings: readonly HeadingEntry[]) {
  const sections: HeadingEntry[][] = [];
  let current: HeadingEntry[] = [];
  for (const h of headings) {
    if (h.level === 1 && current.length > 0) {
      sections.push(current);
      current = [];
    }
    current.push(h);
  }
  if (current.length > 0) sections.push(current);

  return sections.map((section) => {
    const distinct = [...new Set(section.map((h) => h.level))].sort(
      (a, b) => a - b,
    );
    const totalRanks = distinct.length;
    const sizes = new Map<number, string>();
    distinct.forEach((level, rank) => {
      const size =
        totalRanks === 1
          ? MAX_SIZE
          : MAX_SIZE - (rank * (MAX_SIZE - MIN_SIZE)) / (totalRanks - 1);
      sizes.set(level, sizeValue(size));
    });
    return { headings: section, sizes };
  });
}

/**
 * Full rebuild. Scans the top-level headings, sizes each section, puts the
 * level → size map that covers the most headings on the root, and
 * decorates only the headings whose size differs from it.
 */
function buildState(doc: PMNode): HeadingScaleState {
  const headings: HeadingEntry[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name === "heading") {
      headings.push({
        pos: offset,
        level: node.attrs.level as number,
        nodeSize: node.nodeSize,
      });
    }
  });
  if (headings.length === 0) return EMPTY;

  const sections = sectionSizes(headings);
  // The map that sizes the most headings goes on the root (ties: the first).
  const covered = new Map<string, number>();
  let common = sections[0];
  let best = 0;
  for (const section of sections) {
    const key = [...section.sizes].map(([l, v]) => `${l}:${v}`).join(";");
    const count = (covered.get(key) ?? 0) + section.headings.length;
    covered.set(key, count);
    if (count > best) {
      best = count;
      common = section;
    }
  }

  const decorations: Decoration[] = [];
  for (const section of sections) {
    if (section === common) continue;
    for (const h of section.headings) {
      const size = section.sizes.get(h.level) as string;
      if (common.sizes.get(h.level) === size) continue;
      decorations.push(
        Decoration.node(h.pos, h.pos + h.nodeSize, {
          style: `--hd-size: ${size}`,
        }),
      );
    }
  }

  return {
    rootStyle: [...common.sizes]
      .map(([level, value]) => `--hd-l${level}: ${value}`)
      .join("; "),
    decorations: decorations.length
      ? DecorationSet.create(doc, decorations)
      : DecorationSet.empty,
  };
}

export const HeadingScale = Extension.create({
  name: "headingScale",

  addProseMirrorPlugins() {
    return [
      new Plugin<HeadingScaleState>({
        key: headingScalePluginKey,

        state: {
          init(_, state) {
            return buildState(state.doc);
          },

          apply(tr, prev, oldState, newState) {
            if (!tr.docChanged) return prev;
            if (canMapDecorations(tr, oldState.doc)) {
              const decorations = prev.decorations.map(
                tr.mapping,
                newState.doc,
              );
              return decorations === prev.decorations
                ? prev
                : { rootStyle: prev.rootStyle, decorations };
            }
            return buildState(newState.doc);
          },
        },

        props: {
          attributes(state): Record<string, string> {
            const style = headingScalePluginKey.getState(state)?.rootStyle;
            return style ? { style } : {};
          },
          decorations(state) {
            return (
              headingScalePluginKey.getState(state)?.decorations ??
              DecorationSet.empty
            );
          },
        },
      }),
    ];
  },
});
