/**
 * The schema floor of a shared document (plan §6 "Schema floor for
 * shares"; P4.3 toolbar floor). A live share is edited by clients of
 * different builds, and its content must stay within what the oldest one
 * allowed (`minDesktopSchema` from `/api/info`) knows, so a collaborator
 * on a newer build can never freeze an older desktop.
 *
 * Present only where a host sets a floor (the `/s/` view); its storage is
 * read by the action registry's one availability gate, which disables an
 * action whose `minSchema` is above it. No plugin: nothing runs per
 * transaction here.
 */
import { type Editor, Extension } from "@tiptap/core";

export type SchemaFloorOptions = {
  /** The lowest client schema every collaborator of this document has. */
  floor: number;
};

export const SchemaFloor = Extension.create<
  SchemaFloorOptions,
  SchemaFloorOptions
>({
  name: "schemaFloor",
  addOptions: () => ({ floor: Number.POSITIVE_INFINITY }),
  addStorage() {
    return { floor: this.options.floor };
  },
});

/** The editor's floor, or undefined where no host set one. */
export function schemaFloorOf(editor: Editor): number | undefined {
  return (editor.storage as { schemaFloor?: SchemaFloorOptions }).schemaFloor
    ?.floor;
}
