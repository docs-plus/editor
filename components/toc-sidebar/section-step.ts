import type { Node as PMNode } from "@tiptap/pm/model";

import {
  type MovePlan,
  planMove,
  sectionsOf,
} from "@/lib/editor-actions/core/slot";

/**
 * The outline row ⋯'s move (phones and tablets M22): the plan for the
 * section headed by `id` one step `direction`, by the same rule as
 * `section.moveUp` / `section.moveDown`, with the title of the sibling it
 * passes (for "Moved “A” above “B”."), or null at an edge.
 */
export function sectionStep(
  doc: PMNode,
  id: string,
  direction: "up" | "down",
): (MovePlan & { past: string }) | null {
  const sections = sectionsOf(doc);
  const self = sections.find((entry) => entry.id === id);
  const plan = self && planMove(doc, sections, self.pos, direction);
  if (!plan) return null;
  const past = doc.nodeAt(direction === "up" ? plan.target : plan.to);
  return { ...plan, past: past?.textContent ?? "" };
}
