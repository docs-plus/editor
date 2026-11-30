import { Extension } from "@tiptap/core";

import { textDir } from "@/lib/i18n/dir";

/** Text blocks: rendered `dir="auto"` unless a direction is stored. */
export const DIR_TEXT_BLOCKS = ["paragraph", "heading"];

/**
 * Containers: rendered with a `dir` only when one is stored, because
 * `dir="auto"` skips descendants that carry their own `dir`, so it would
 * always resolve left to right around the text blocks above.
 */
export const DIR_CONTAINERS = [
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "tableCell",
  "tableHeader",
];

/** A pasted `dir`, kept only when it overrides what the text gives. */
const parseTextBlockDir = (element: HTMLElement) => {
  const dir = element.getAttribute("dir");
  return (dir === "ltr" || dir === "rtl") &&
    dir !== textDir(element.textContent ?? "")
    ? dir
    : null;
};

/**
 * Right-to-left document blocks (P2.13, details E5; languages design §4.7).
 * A `dir` attribute on text blocks and their containers, `null` by default,
 * so documents are unchanged until someone overrides a block's direction
 * (y-tiptap stores no `null` attribute). Text blocks render `dir="auto"`,
 * so each follows its first letter. Enter keeps a stored direction (the
 * attribute is kept on split). The editor root keeps the interface's
 * direction: Tiptap's editor-wide `textDirection` option stays unset.
 */
export const BlockDirection = Extension.create({
  name: "blockDirection",

  addGlobalAttributes: () => [
    {
      types: DIR_TEXT_BLOCKS,
      attributes: {
        dir: {
          default: null,
          parseHTML: parseTextBlockDir,
          renderHTML: ({ dir }) => ({ dir: dir ?? "auto" }),
        },
      },
    },
    {
      types: DIR_CONTAINERS,
      attributes: {
        dir: {
          default: null,
          // Pasted pages mark every block `ltr`: only `rtl` is news here.
          parseHTML: (element) =>
            element.getAttribute("dir") === "rtl" ? "rtl" : null,
          renderHTML: ({ dir }) => (dir ? { dir } : {}),
        },
      },
    },
  ],
});
