/**
 * Whether a page asks for a pseudo-locale (languages design §3.12): the
 * `lang` query parameter, or the choice the tab's session remembers. The
 * shell checks this before it loads `pseudo-boot.ts`, so a dev page that
 * didn't ask loads nothing. Dev and CI only, behind
 * `NEXT_PUBLIC_PSEUDO_LOCALES=1`.
 */

/** The query parameter that picks a pseudo-locale. */
export const PSEUDO_LANG_PARAM = "lang";
/** Where the tab's session remembers it. */
export const PSEUDO_SESSION_KEY = "tinydocy-pseudo-lang";

export function pseudoLocaleAsked(): boolean {
  if (new URLSearchParams(location.search).has(PSEUDO_LANG_PARAM)) return true;
  try {
    return sessionStorage.getItem(PSEUDO_SESSION_KEY) !== null;
  } catch {
    return false;
  }
}
