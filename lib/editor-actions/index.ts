/**
 * The one composed registry. Frozen file: tracks never edit it; each adds
 * actions to the file it owns (contract §4):
 * - `core-actions.ts`    PR D1
 * - `surface-actions.ts` PR D2
 * - `v11-actions.ts`     PR E
 * - `comment-actions.ts` comments P4.9 (contract A19)
 * - `document-actions.ts` P2.12 surfaces (contract A21)
 * Order here is palette order within a group.
 */
import { commentActions } from "@/lib/editor-actions/comment-actions";
import { coreActions } from "@/lib/editor-actions/core-actions";
import { documentActions } from "@/lib/editor-actions/document-actions";
import { createRegistry } from "@/lib/editor-actions/registry";
import { surfaceActions } from "@/lib/editor-actions/surface-actions";
import { v11Actions } from "@/lib/editor-actions/v11-actions";

export const editorActions = createRegistry([
  ...coreActions,
  ...surfaceActions,
  ...v11Actions,
  ...commentActions,
  ...documentActions,
]);
