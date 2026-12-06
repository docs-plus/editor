/**
 * STUB, delete on integration. The seed command reads the showcase from
 * `@/lib/showcase/content` (`buildShowcase`), which lands on another
 * branch. Until then it seeds the writer's test fixture through this file.
 * Integration: in `scripts/seed-showcase.ts`, change the one import of
 * this file to `@/lib/showcase/content`, then delete this file.
 */
import type { Showcase } from "@/lib/showcase/types";
import { fixtureShowcase } from "@/tests/unit/showcase/writer/fixture";

export const buildShowcase = (): Showcase => fixtureShowcase();
