import { createLucideIcon } from "lucide-react";

/**
 * lucide's A-arrow-down and A-arrow-up (v1.72), copied for the Page
 * popover's lazy chunk, as `components/smart-toolbar/type-icon.ts` does:
 * a lucide icon imported through `lib/icons` from a lazy chunk is shared
 * with the editor chunk group, which Turbopack then splits.
 */
const LETTER: [string, { d: string; key: string }][] = [
  ["path", { d: "M18 16V7", key: "ty0viw" }],
  ["path", { d: "m2 16 4.039-9.69a.5.5 0 0 1 .923 0L11 16", key: "d5nyq2" }],
  ["path", { d: "M3.304 13h6.392", key: "1q3zxz" }],
];

export const SmallerTextIcon = createLucideIcon({
  name: "a-arrow-down",
  size: 24,
  node: [["path", { d: "m14 12 4 4 4-4", key: "buelq4" }], ...LETTER],
});

export const LargerTextIcon = createLucideIcon({
  name: "a-arrow-up",
  size: 24,
  node: [["path", { d: "m14 11 4-4 4 4", key: "1pu57t" }], ...LETTER],
});
