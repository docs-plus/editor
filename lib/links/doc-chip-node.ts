/**
 * The smart chip's schema node (search-linking §4.2a, C1–C3, C9):
 * `docChip { href, label }`, an inline atom that shows a document's
 * current title. The title is resolved only when the chip renders (the
 * host's node view); no code path writes a title into Yjs. `label` is the
 * title at insert time: the fallback for collaborators, exports and
 * unresolved chips.
 *
 * This file is the schema alone (no node view, no plugins), shared by the
 * library host's extension (`doc-chip.ts`) and the headless schema
 * (desktop export, IM1). The public sandbox never loads it, so its schema,
 * `SCHEMA_NODE_NAMES` and Hocus allowlist stay unchanged.
 */
import { Node } from "@tiptap/core";

import { parseDocLink } from "@/lib/links/doc-link";

export const DOC_CHIP = "docChip";

/** An href longer than this is never a chip (C2). */
export const CHIP_HREF_MAX = 256;
/** `label` is clamped to this many graphemes (C2). */
export const CHIP_LABEL_MAX = 200;

/** Bidi embeddings, overrides, isolates and marks; ZWNJ (U+200C) stays. */
const BIDI_CONTROLS = /[‎‏‪-‮⁦-⁩]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/**
 * A label as stored: controls and bidi controls stripped, whitespace
 * collapsed, at most `CHIP_LABEL_MAX` graphemes (never splitting an emoji
 * or a letter from its ZWNJ).
 */
export function clampLabel(value: unknown): string {
  if (typeof value !== "string") return "";
  const clean = value
    .replace(BIDI_CONTROLS, "")
    .replace(CONTROLS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!segmenter) return [...clean].slice(0, CHIP_LABEL_MAX).join("");
  let out = "";
  let count = 0;
  for (const { segment } of segmenter.segment(clean)) {
    if (count === CHIP_LABEL_MAX) break;
    out += segment;
    count += 1;
  }
  return out;
}

/** The href if it is a document link a chip may hold, else null. */
export function chipHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length > CHIP_HREF_MAX) return null;
  return parseDocLink(value) ? value : null;
}

export const DocChipNode = Node.create({
  name: DOC_CHIP,
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  draggable: false,
  marks: "",

  addAttributes() {
    return {
      // Stored as written; every render re-parses it, and a value that
      // doesn't parse renders as a link this version can't open.
      href: { default: null },
      label: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "a[data-doc-chip]",
        // Ahead of the Hyperlink mark's `a[href]`.
        priority: 60,
        getAttrs: (element) => {
          const href = chipHref(element.getAttribute("href"));
          if (!href) return false;
          return { href, label: clampLabel(element.textContent) };
        },
      },
    ];
  },

  renderHTML({ node }) {
    // Elsewhere the chip is an ordinary link with its label (§4.2a Clipboard).
    return [
      "a",
      { "data-doc-chip": "", href: chipHref(node.attrs.href) ?? "" },
      clampLabel(node.attrs.label),
    ];
  },

  renderText({ node }) {
    return clampLabel(node.attrs.label);
  },

  // Single-document Markdown: the label as escaped text, never a
  // `tinydocy:` link (§4.2a Exports). Export all relinks before writing.
  renderMarkdown(node) {
    return clampLabel(node.attrs?.label).replace(/[\\`*_[\]<>#!|~]/g, "\\$&");
  },
});
