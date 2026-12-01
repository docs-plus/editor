/**
 * **Restore this version…** for an imported backup of a document that is
 * already here (web library §6.4, desktop plan §5.3 lineage dialog): the
 * open document becomes the backup's content as **one forward edit**.
 * `updateYFragment` rewrites only what differs, inside one transaction
 * with the caller's origin, so the editor's undo manager (which tracks
 * that origin) can take it back in one step, and collaborators merge it
 * like any edit. Nothing outside the document fragment (comments, other
 * shared types) is touched.
 *
 * Load it lazily (the restore dialog's chunk): it carries the headless
 * schema and the Yjs binding.
 */
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  DOCUMENT_FRAGMENT,
  yDocToProseMirror,
} from "@/lib/headless/headless-schema";

/**
 * Makes `ydoc`'s document match `state` (one update of a document, as an
 * import converts it). Throws `SchemaMismatchError` for content this
 * build's schema doesn't know, before anything changes.
 */
export function restoreVersion(
  ydoc: Y.Doc,
  state: Uint8Array,
  origin: unknown,
): void {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, state);
    const node = yDocToProseMirror(scratch);
    ydoc.transact(() => {
      updateYFragment(ydoc, ydoc.getXmlFragment(DOCUMENT_FRAGMENT), node, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    }, origin);
  } finally {
    scratch.destroy();
  }
}
