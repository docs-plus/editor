import { announce } from "@/lib/announce";
import { actionLabel } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import {
  removeFormat,
  restoreFormat,
  type SavedFormat,
} from "@/lib/saved-formats";

/**
 * Removes a saved format at once (no confirm row), with Undo on the pill
 * for 5 s (design pass §4): Undo puts it back where it was.
 */
export function removeFormatWithUndo(format: SavedFormat, index: number): void {
  removeFormat(format.id);
  announce(
    t("menus.formats.removed", "Removed ‘{name}’", { name: format.name }),
    {
      done: true,
      action: {
        label: actionLabel({ id: "history.undo", label: "Undo" }),
        run: () => {
          if (restoreFormat(format, index)) {
            announce(
              t("menus.formats.restored", "Restored ‘{name}’", {
                name: format.name,
              }),
              {
                done: true,
              },
            );
          }
        },
      },
    },
  );
}
