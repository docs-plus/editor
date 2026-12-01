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
  FileDownIcon,
  FileTextIcon,
  LetterTextIcon,
  LinkIcon,
  PrinterIcon,
} from "@/lib/icons";
import { revealLinkedFrom } from "@/lib/linked-from-events";
import { printWithImages } from "@/lib/print-images";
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

const DOWNLOAD_FAILED =
  "Couldn’t prepare the download. Check your connection and try again.";

/**
 * Download's lazy chunk, on the web only. The build target is compared
 * inline, so the desktop build drops the `import()` and never emits the
 * chunk (an imported constant would not fold before chunking).
 */
const loadDownload = () =>
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? Promise.reject(new Error("Download is web only"))
    : import("@/lib/document-download");

/**
 * Fetches Download's chunk while the browser is idle, once ⋯ or the phone
 * sheet has opened, so a download works offline too. Once per page.
 */
let prefetched = false;
export function prefetchDownload(): void {
  if (prefetched || process.env.NEXT_PUBLIC_APP_TARGET === "desktop") return;
  prefetched = true;
  const fetch = () => {
    loadDownload().catch(() => {
      prefetched = false;
    });
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(fetch, { timeout: 5000 });
  } else setTimeout(fetch, 1);
}

/**
 * Download as `.tinydoc` or `.md` (P2.10): the file is made in the page
 * from its own lazy chunk (`lib/document-download.ts`), no server request.
 * The download itself runs in the chunk's callback, which is synchronous
 * once the chunk is in (prefetched when ⋯ opens).
 */
function download(kind: "tinydoc" | "md"): DocumentActionBody {
  return {
    icon: kind === "tinydoc" ? FileDownIcon : FileTextIcon,
    keywords:
      kind === "tinydoc"
        ? [
            "save",
            "export",
            "tinydocy document",
            "file",
            "library",
            "desktop",
            "copy",
          ]
        : ["save", "export", "markdown", "file", "text"],
    enabled: () => true,
    run(editor) {
      const start = () =>
        loadDownload().then(
          ({ downloadDocument }) => downloadDocument(editor, kind),
          () =>
            announce(DOWNLOAD_FAILED, {
              action: { label: "Retry", run: start },
            }),
        );
      void start();
      return true;
    },
  };
}

/**
 * The browser's own ⌘P (or Ctrl+P), so the web advertises it. The desktop
 * app binds it in its File menu (P2.9a); until then it shows none.
 */
const PRINT_SHORTCUT =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop" ? undefined : "Mod-p";

/**
 * Print… (E6): the OS print dialog, once the menu, sheet or palette that
 * ran it has closed, so it never prints open (the palette hands focus back
 * before it runs), and once every image has loaded and decoded (P2.9b+,
 * `lib/print-images.ts`). The print stylesheet does the rest.
 */
const print: DocumentActionBody = {
  icon: PrinterIcon,
  keywords: ["pdf", "save as pdf", "paper", "export"],
  shortcut: PRINT_SHORTCUT,
  enabled: () => true,
  run() {
    const closing =
      closingSurface() ?? document.querySelector("[data-command-palette]");
    void whenGone(closing).then(() => printWithImages());
    return true;
  },
};

/**
 * Links to This Document (search-linking §5, LK4): expands the Linked
 * from section, scrolls to it and focuses its first row, once the surface
 * that ran it has gone. Offered in library hosts only (the sandbox has no
 * backlinks, §6); unavailable while nothing links here.
 */
const linksToThis: DocumentActionBody = {
  icon: LinkIcon,
  keywords: ["backlinks", "linked from", "references", "mentions"],
  enabled: () =>
    document.getElementById("linked-from")
      ? true
      : { reason: "No other document links here." },
  run() {
    const closing = closingSurface();
    void whenGone(closing).then(() => revealLinkedFrom());
    return true;
  },
};

/**
 * The desktop app's session refuses downloads until managed export (P2.8)
 * owns them, so its build leaves Download out. Folded at build time.
 */
const WEB = process.env.NEXT_PUBLIC_APP_TARGET !== "desktop";

export const DOCUMENT_ACTION_BODIES: Partial<
  Record<DocumentActionId, DocumentActionBody>
> = {
  "block.moveUp": blockMove("up"),
  "block.moveDown": blockMove("down"),
  "block.duplicate": duplicate,
  "document.wordCount": wordCount,
  ...(WEB
    ? {
        "document.downloadTinydoc": download("tinydoc"),
        "document.downloadMarkdown": download("md"),
      }
    : {}),
  "document.print": print,
  // Library hosts only: the web sandbox has no Linked from (§6).
  ...(WEB ? {} : { "document.linksToThis": linksToThis }),
};

setDocumentActionBodies(DOCUMENT_ACTION_BODIES);
