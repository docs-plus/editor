/**
 * Reads a live share's schema floor from an editor (P4.3 toolbar floor).
 * The `SchemaFloor` extension (`extensions/schema-floor/`) holds it in its
 * storage; the host that sets a floor (the `/s/` view) passes that
 * extension, so the editor chunk carries only this reader, which the action
 * registry's availability gate calls.
 */
import type { Editor } from "@tiptap/core";

/** The `SchemaFloor` extension's name, and its storage key. */
export const SCHEMA_FLOOR_EXTENSION = "schemaFloor";

/** The editor's floor, or undefined where no host set one. */
export function schemaFloorOf(editor: Editor): number | undefined {
  const storage = editor.storage as unknown as Record<
    string,
    { floor?: number } | undefined
  >;
  return storage[SCHEMA_FLOOR_EXTENSION]?.floor;
}
