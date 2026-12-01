/**
 * Where the web library lives (web library §5.3, §5.5, W4). Pure and tiny:
 * the sandbox's layout reads it too, to keep analytics off the library.
 *
 * Owner question Q1 (§12) recommends a separate origin; until its DNS and
 * certificate exist (D11, an owner action) the library is served at
 * {@link LIBRARY_PATH} on the sandbox origin, and `LIBRARY_HOST` (build
 * time, `next.config.ts`) maps that host's `/` to the same page.
 */

/** The library route on the sandbox origin. Document ids never follow it. */
export const LIBRARY_PATH = "/library";

/** The id of the library page's root element, server-rendered. */
export const LIBRARY_SURFACE_ID = "tinydocy-library";

/** True on the library page (whatever its URL): no analytics there (§5.3). */
export function isLibrarySurface(): boolean {
  return (
    typeof document !== "undefined" &&
    document.getElementById(LIBRARY_SURFACE_ID) !== null
  );
}

/**
 * The public sandbox, from the library: always a full page load, never a
 * client-side route change. It is another place (another origin once the
 * library has its own, W-D8), so the library's document and state never
 * carry over, and the sandbox's analytics never start inside the library.
 */
export const SANDBOX_HREF = "/";
