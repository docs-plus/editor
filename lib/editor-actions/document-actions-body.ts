import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";

import {
  type BlockMoveOptions,
  canDuplicateBlock,
  canMoveBlock,
  duplicateBlock,
  moveBlock,
} from "@/extensions/block-move";
import { headingFoldPluginKey } from "@/extensions/heading-fold/heading-fold-plugin";
import { announce } from "@/lib/announce";
import {
  type DocumentActionBody,
  type DocumentActionId,
  setDocumentActionBodies,
} from "@/lib/editor-actions/document-actions";
import type { Ctx } from "@/lib/editor-actions/types";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyPlusIcon,
  LetterTextIcon,
  PrinterIcon,
} from "@/lib/icons";
import { closingSurface, whenGone } from "@/lib/when-gone";

/*
 * The lazy half of `document-actions.ts` (P2.12): installed when a surface
 * that lists the actions (⋯, the palette, the phone sheet) imports this
 * module. The block-move engine and the word count's surface never load
 * with the editor chunk.
 */

/** A folded section moves, and is copied, as one unit (details spec E4). */
const foldOf = (state: EditorState): BlockMoveOptions => ({
  foldedIds: headingFoldPluginKey.getState(state)?.foldedIds,
});

const BLOCK_DONE = {
  up: "Block moved up.",
  down: "Block moved down.",
} as const;

function blockMove(direction: "up" | "down"): DocumentActionBody {
  return {
    icon: direction === "up" ? ArrowUpIcon : ArrowDownIcon,
    keywords: ["move", "reorder", "paragraph", direction],
    enabled: (ctx: Ctx) =>
      ctx.memo(`block:${direction}`, () =>
        canMoveBlock(ctx.state, direction, foldOf(ctx.state)),
      ),
    run(editor: Editor) {
      const moved = moveBlock(editor, direction, foldOf(editor.state));
      if (moved) announce(BLOCK_DONE[direction], { done: true });
      return moved;
    },
  };
}

const duplicate: DocumentActionBody = {
  icon: CopyPlusIcon,
  keywords: ["copy", "clone", "paragraph"],
  enabled: (ctx) =>
    ctx.memo("block:duplicate", () =>
      canDuplicateBlock(ctx.state, foldOf(ctx.state)),
    ),
  run(editor) {
    const copied = duplicateBlock(editor, foldOf(editor.state));
    if (copied) announce("Block duplicated.", { done: true });
    return copied;
  },
};

const WORD_COUNT_FAILED =
  "Couldn’t open the word count. Check your connection and try again.";

const wordCount: DocumentActionBody = {
  icon: LetterTextIcon,
  keywords: ["words", "characters", "length", "statistics", "count"],
  enabled: () => true,
  run(editor) {
    const closing = closingSurface();
    const open = () =>
      import("@/components/word-count/word-count-host").then(
        ({ openWordCount }) => openWordCount(editor, closing),
        () =>
          announce(WORD_COUNT_FAILED, {
            action: { label: "Retry", run: open },
          }),
      );
    void open();
    return true;
  },
};

/**
 * The browser's own ⌘P (or Ctrl+P), so the web advertises it. The desktop
 * app binds it in its File menu (P2.9a); until then it shows none.
 */
const PRINT_SHORTCUT =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop" ? undefined : "Mod-p";

/**
 * Print… (E6): the OS print dialog, once the menu, sheet or palette that
 * ran it has closed, so it never prints open (the palette hands focus back
 * before it runs). The print stylesheet does the rest.
 */
const print: DocumentActionBody = {
  icon: PrinterIcon,
  keywords: ["pdf", "save as pdf", "paper", "export"],
  shortcut: PRINT_SHORTCUT,
  enabled: () => true,
  run() {
    const closing =
      closingSurface() ?? document.querySelector("[data-command-palette]");
    void whenGone(closing).then(() => window.print());
    return true;
  },
};

export const DOCUMENT_ACTION_BODIES: Record<
  DocumentActionId,
  DocumentActionBody
> = {
  "block.moveUp": blockMove("up"),
  "block.moveDown": blockMove("down"),
  "block.duplicate": duplicate,
  "document.wordCount": wordCount,
  "document.print": print,
};

setDocumentActionBodies(DOCUMENT_ACTION_BODIES);
