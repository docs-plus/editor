/**
 * A registered action's label in the interface language, for chrome that
 * names the same thing as an action ("Bullet list", "Toggle outline"): the
 * registry's English already ships, so the caller adds no second copy and
 * no key (languages design §3.3, the registry render boundary).
 */
import { editorActions } from "@/lib/editor-actions";
import { actionLabel } from "@/lib/i18n/registry-labels";

export function registeredLabel(id: string): string {
  const action = editorActions.get(id);
  return action ? actionLabel(action) : "";
}
