/**
 * The palette's template rows (TM1) reach the desktop shell as a window
 * event, so the palette's chunk imports nothing from the shell.
 * Dependency-free.
 */
export const TEMPLATE_EVENT = "tinydocy:templates";

export type TemplateAction = "new" | "save";

export function requestTemplateAction(action: TemplateAction): void {
  window.dispatchEvent(new CustomEvent(TEMPLATE_EVENT, { detail: action }));
}
