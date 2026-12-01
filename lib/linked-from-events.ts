/**
 * Links to This Document (search-linking §5): ⋯, the palette and the word
 * count's "Linked from N documents" row ask the Linked from section to
 * expand, scroll into view and focus its first row. A window event, so
 * those lazy surfaces import nothing of the section (or of the library),
 * and a page without the section (the web sandbox) simply has no listener.
 * Dependency-free, and outside `lib/links/`: the word count is reached from
 * the editor's modules, which may load nothing of `lib/links`
 * (`tests/unit/lib/import-boundaries.test.ts`).
 */
export const REVEAL_LINKED_FROM = "tinydocy:reveal-linked-from";

/** The section's element (`components/library/linked-from.tsx`). */
const section = () => document.getElementById("linked-from");

/** How many documents link here, when the section is on the page. */
export function linkedFromCount(): number | null {
  const count = Number(section()?.dataset.count);
  return Number.isInteger(count) && count > 0 ? count : null;
}

/** Asks the section to reveal itself; false when there is none. */
export function revealLinkedFrom(): boolean {
  if (!section()) return false;
  window.dispatchEvent(new CustomEvent(REVEAL_LINKED_FROM));
  return true;
}
