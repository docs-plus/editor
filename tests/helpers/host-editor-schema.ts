import { getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { DocChipNode } from "@/lib/links/doc-chip-node";

/**
 * A library document's editor schema: the sandbox's plus the link host's
 * `docChip` (search-linking §4.2a). Kept apart from `editor-schema.ts`,
 * which the fixture generators import.
 */
export function getHostEditorSchema(): Schema {
  return getSchema(
    buildDocumentEditorExtensions({
      linkHost: { extensions: [DocChipNode] },
      documentId: "schema-test",
      ydoc: new Y.Doc(),
      awareness: {} as Awareness,
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }),
  );
}
