import { KEPT_CLASSIC_MARKER, type LookMarker } from "@/lib/prefs/schema";

/**
 * The page look a test opens in. Every browser gets the new look unless it
 * keeps the previous one (`classic`) under its own marker (preferences
 * design §5.6), so a test that needs `classic` seeds that marker.
 */
export type Look = "new" | "classic";

/** The `tinydocy-look` value that opens `look`. */
export function lookMarker(look: Look): LookMarker {
  return look === "classic" ? KEPT_CLASSIC_MARKER : "new";
}
