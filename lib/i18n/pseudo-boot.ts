/**
 * The pseudo-locales at runtime (languages design §3.12), dev and CI only:
 * with `NEXT_PUBLIC_PSEUDO_LOCALES=1` (`make dev` sets it), `?lang=en-XA`
 * or `?lang=ar-XB` builds that pseudo-locale from the English catalogs and
 * sets it before the shell renders, and `?lang=en` goes back to English.
 * The choice lasts for the tab's session, so reloads keep it.
 *
 * Loaded by a dynamic import that a production build drops
 * (`editor-app.tsx` checks the flag inline), so production never carries
 * it, the catalogs or the formatter. It sets `<html lang dir>` itself:
 * the boot script does that for real languages from L1b on.
 */
import { dirOf, SOURCE_LOCALE } from "@/lib/i18n/dir";
import { isPseudoLocale, pseudoMessage } from "@/lib/i18n/pseudo";
import { addMessages, setUiLocale } from "@/lib/i18n/t-core";
import { CATALOG_LOADERS } from "@/locales/loaders";

/** The query parameter that picks a pseudo-locale. */
export const PSEUDO_LANG_PARAM = "lang";
const SESSION_KEY = "tinydocy-pseudo-lang";

/**
 * The pseudo-locale a page asks for: the `lang` parameter when present
 * (any other value, such as `en`, means English), else the session's.
 */
export function requestedPseudoLocale(
  search: string,
  stored: string | null,
): string | null {
  const asked = new URLSearchParams(search).get(PSEUDO_LANG_PARAM);
  const locale = asked ?? stored;
  return locale && isPseudoLocale(locale) ? locale : null;
}

function rememberedLocale(search: string): string | null {
  const asked = new URLSearchParams(search).get(PSEUDO_LANG_PARAM);
  try {
    if (asked === null) return sessionStorage.getItem(SESSION_KEY);
    if (isPseudoLocale(asked)) sessionStorage.setItem(SESSION_KEY, asked);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage blocked: the parameter still applies to this load.
  }
  return null;
}

/** Every English message, in `locale`. */
export async function pseudoCatalog(
  locale: string,
): Promise<Record<string, string>> {
  if (!isPseudoLocale(locale)) return {};
  const modules = await Promise.all(
    Object.values(CATALOG_LOADERS[SOURCE_LOCALE] ?? {}).map((load) => load()),
  );
  const messages: Record<string, string> = {};
  for (const { default: catalog } of modules) {
    for (const [key, english] of Object.entries(catalog)) {
      messages[key] = pseudoMessage(String(english), locale);
    }
  }
  return messages;
}

/**
 * Applies the requested pseudo-locale, if any, and resolves with it (or
 * null for English). A failure leaves the page in English.
 */
export async function bootPseudoLocale(): Promise<string | null> {
  const locale = requestedPseudoLocale(
    location.search,
    rememberedLocale(location.search),
  );
  if (!locale) return null;
  try {
    const messages = await pseudoCatalog(locale);
    setUiLocale(locale);
    addMessages(messages);
    document.documentElement.lang = locale;
    document.documentElement.dir = dirOf(locale);
    return locale;
  } catch (error) {
    console.warn("i18n: pseudo-locale failed to load; showing English", error);
    return null;
  }
}
