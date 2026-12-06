/**
 * The showcase's slugs and heading ids, in one place so documents can link
 * to each other's headings without importing each other.
 *
 * Heading ids are UUID-shaped, like the editor's `UniqueID`, and derived
 * from `<slug>/<key>`, so a re-seed gives every heading the same id and
 * the outline's fold state and links stay keyed.
 */

/** FNV-1a over UTF-16 code units, seeded, as an unsigned 32-bit value. */
function fnv1a(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

const SEEDS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];

/** A version-4-shaped UUID that depends only on `slug` and `key`. */
export function stableHeadingId(slug: string, key: string): string {
  const hex = SEEDS.map((seed) =>
    fnv1a(`${slug}/${key}`, seed).toString(16).padStart(8, "0"),
  ).join("");
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function headingIds<const K extends string>(
  slug: string,
  keys: readonly K[],
): Readonly<Record<K, string>> {
  return Object.fromEntries(
    keys.map((key) => [key, stableHeadingId(slug, key)]),
  ) as Record<K, string>;
}

/** Slugs, in tab order. */
export const SLUGS = {
  launchPlan: "launch-plan",
  productSpec: "product-spec",
  fieldResearch: "field-research",
  syncDesign: "sync-design",
  weeklySync: "weekly-sync",
  roadmap: "roadmap",
  fieldGuideFa: "field-guide-fa",
  retrospective: "retrospective",
} as const;

export const IDS = {
  launchPlan: headingIds(SLUGS.launchPlan, [
    "title",
    "why",
    "goals",
    "nonGoals",
    "owners",
    "timeline",
    "keyDates",
    "checklist",
    "film",
    "risks",
    "riskSync",
    "riskSyncPlan",
    "riskSpecies",
    "riskSpeciesPlan",
    "related",
  ]),
  productSpec: headingIds(SLUGS.productSpec, [
    "title",
    "problem",
    "audience",
    "requirements",
    "planning",
    "routes",
    "routeAccess",
    "nightWalks",
    "during",
    "after",
    "summary",
    "states",
    "measures",
  ]),
  fieldResearch: headingIds(SLUGS.fieldResearch, [
    "title",
    "method",
    "findings",
    "walking",
    "notifications",
    "offline",
    "survey",
    "focus",
    "analysis",
    "next",
  ]),
  syncDesign: headingIds(SLUGS.syncDesign, [
    "title",
    "context",
    "decision",
    "flow",
    "model",
    "loop",
    "payload",
    "conflicts",
    "rollout",
    "questions",
  ]),
  weeklySync: headingIds(SLUGS.weeklySync, [
    "title",
    "agenda",
    "updates",
    "product",
    "engineering",
    "content",
    "community",
    "decisions",
    "actions",
  ]),
  roadmap: headingIds(SLUGS.roadmap, [
    "title",
    "themes",
    "quarters",
    "milestones",
    "growth",
    "discovery",
    "quality",
    "notPlanned",
  ]),
  fieldGuideFa: headingIds(SLUGS.fieldGuideFa, [
    "title",
    "before",
    "plane",
    "planeSigns",
    "mulberry",
    "pomegranate",
    "seasons",
    "remaining",
  ]),
  retrospective: headingIds(SLUGS.retrospective, [
    "title",
    "well",
    "hard",
    "change",
    "themes",
    "weekly",
    "actions",
    "thanks",
  ]),
} as const;

/** The one image: bundled with the app, so it loads same-origin, offline too. */
export const WIREFRAME_IMAGE = "/playground/welcome.png";
