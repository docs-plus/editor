/**
 * The showcase seed's content (spec: docs/superpowers/specs/2026-12-06-showcase-seed.md):
 * Thimbleleaf, a small team about to launch a pocket field guide to city
 * trees, and the workspace they use to get there. Every editor feature
 * appears in a document where a real team would use it; the inventory
 * (`inventory.ts`) and its unit test prove the coverage.
 *
 * Pure and deterministic: no clock, no randomness; the same JSON every call.
 */
import type { Showcase } from "@/lib/showcase/types";

import { fieldGuideFa } from "./docs/field-guide-fa";
import { fieldResearch } from "./docs/field-research";
import { launchPlan } from "./docs/launch-plan";
import { productSpec } from "./docs/product-spec";
import { retrospective } from "./docs/retrospective";
import { roadmap } from "./docs/roadmap";
import { syncDesign } from "./docs/sync-design";
import { weeklySync } from "./docs/weekly-sync";
import { PEOPLE } from "./people";

export const SHOWCASE_PREMISE =
  "Thimbleleaf, a six-person team, is weeks away from launching a pocket field guide to city trees; this is their shared workspace.";

export function buildShowcase(): Showcase {
  return {
    premise: SHOWCASE_PREMISE,
    people: PEOPLE.map((person) => ({ ...person })),
    docs: [
      launchPlan(),
      productSpec(),
      fieldResearch(),
      syncDesign(),
      weeklySync(),
      roadmap(),
      fieldGuideFa(),
      retrospective(),
    ],
  };
}
