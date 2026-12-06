import type { ShowcasePerson } from "@/lib/showcase/types";

/**
 * Thimbleleaf's team. Colours come from the app's caret palette
 * (`CARET_COLORS` in `lib/identity-rules.ts`), one each.
 */
export const PEOPLE = [
  { id: "maya", name: "Maya Okafor", color: "#4DB6AC" },
  { id: "tomas", name: "Tomás Herrera", color: "#64B5F6" },
  { id: "priya", name: "Priya Raman", color: "#BA68C8" },
  { id: "leila", name: "Leila Ahmadi", color: "#F06292" },
  { id: "jonah", name: "Jonah Becker", color: "#81C784" },
  { id: "ama", name: "Ama Mensah", color: "#FFB74D" },
] as const satisfies readonly ShowcasePerson[];

export type PersonId = (typeof PEOPLE)[number]["id"];
