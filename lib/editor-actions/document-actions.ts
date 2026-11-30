import type { Editor } from "@tiptap/core";

import type {
  ActionGroup,
  AnyAction,
  Ctx,
  Enabled,
  IconComponent,
  KeyCombo,
} from "@/lib/editor-actions/types";

/**
 * P2.12's surfaces (details spec §5 E3, E4, E6) and P2.10's web Download,
 * contract A23. Prefixes
 * `block.` (Format in the palette) and `document.` (View; they change
 * nothing). Only the ids and labels are in the editor chunk: what each
 * action checks and does (the block-move engine, word count, download,
 * print), its
 * icon, keywords and shortcut come from `document-actions-body.ts`, which
 * the lazy surfaces that list them (⋯, the palette, the phone sheet)
 * import, as `style-lift.ts` does for the text styles. Until a surface
 * has installed it, the actions are offered nowhere and run nothing.
 */

export type DocumentActionId =
  | "block.moveUp"
  | "block.moveDown"
  | "block.duplicate"
  | "document.wordCount"
  | "document.downloadTinydoc"
  | "document.downloadMarkdown"
  | "document.print"
  | "document.linksToThis";

export interface DocumentActionBody {
  enabled(ctx: Ctx): Enabled;
  run(editor: Editor): boolean;
  icon?: IconComponent;
  keywords?: readonly string[];
  shortcut?: KeyCombo;
}

type Bodies = Partial<Record<DocumentActionId, DocumentActionBody>>;

let bodies: Bodies | undefined;

/**
 * Installs the lazy half (`document-actions-body.ts`). An id it leaves out
 * stays unoffered (Download in the desktop build).
 */
export function setDocumentActionBodies(next: Bodies): void {
  bodies = next;
}

function documentAction(
  id: DocumentActionId,
  label: string,
  group: ActionGroup,
  mutates?: false,
): AnyAction {
  const body = () => bodies?.[id];
  return {
    id,
    label,
    group,
    contexts: "any",
    mutates,
    get icon() {
      return body()?.icon;
    },
    get keywords() {
      return body()?.keywords;
    },
    get shortcut() {
      return body()?.shortcut;
    },
    offered: () => !!body(),
    enabled: (ctx) => body()?.enabled(ctx) ?? { reason: "Not available." },
    run: (editor) => !!body()?.run(editor),
  };
}

export const documentActions: readonly AnyAction[] = [
  documentAction("block.moveUp", "Move block up", "format"),
  documentAction("block.moveDown", "Move block down", "format"),
  documentAction("block.duplicate", "Duplicate block", "format"),
  documentAction("document.wordCount", "Word count", "view", false),
  documentAction(
    "document.downloadTinydoc",
    "Download .tinydoc",
    "view",
    false,
  ),
  documentAction("document.downloadMarkdown", "Download .md", "view", false),
  documentAction("document.print", "Print…", "view", false),
  // Library hosts only (LK4): the web sandbox has no Linked from (§6). An
  // inline check, so the web build drops the id and label (an imported
  // constant would not fold).
  ...(process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? [
        documentAction(
          "document.linksToThis",
          "Links to This Document",
          "view",
          false,
        ),
      ]
    : []),
];
