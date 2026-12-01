/**
 * A lazy surface and its messages in one step (languages design §3.7):
 * `lazyWithMessages("slash", () => import("./slash/slash-menu"))` fetches
 * the chunk and the interface language's `slash` catalog together, with no
 * waterfall between them, and resolves once both are in. English is the
 * source and needs no catalog, so there it is the importer alone.
 *
 * Eager: the editor's surface loaders use it, so it imports only `t-core`
 * and `dir.ts`. The generated loader map (`locales/loaders.ts`) is fetched
 * with `import()` the first time another language asks, so neither the map
 * nor any catalog enters the editor chunk
 * (`tests/unit/i18n/editor-chunk-imports.test.ts`).
 *
 * A catalog that fails to load leaves its messages in English (the surface
 * still opens) and is fetched again by the next call. The pseudo-locales
 * have no catalog files: `pseudo-boot.ts` adds every message at boot.
 */
import { SOURCE_LOCALE } from "@/lib/i18n/dir";
import { addMessages, uiLocale } from "@/lib/i18n/t-core";

const loading = new Map<string, Promise<void>>();

/** A catalog's texts: English maps key → text, translations key → `{ text }`. */
export function catalogTexts(
  catalog: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const [key, entry] of Object.entries(catalog)) {
    const text =
      typeof entry === "string"
        ? entry
        : (entry as { text?: unknown } | null)?.text;
    if (typeof text === "string") texts[key] = text;
  }
  return texts;
}

/** Loads one namespace of the interface language, once per language. */
export function loadMessages(ns: string): Promise<void> {
  const locale = uiLocale();
  if (locale === SOURCE_LOCALE) return Promise.resolve();
  const id = `${locale}/${ns}`;
  let pending = loading.get(id);
  if (!pending) {
    pending = import("@/locales/loaders")
      .then(({ CATALOG_LOADERS }) => CATALOG_LOADERS[locale]?.[ns]?.())
      .then((module) => {
        if (module) addMessages(catalogTexts(module.default));
      })
      .catch((error: unknown) => {
        loading.delete(id);
        console.warn(`i18n: "${ns}" messages did not load`, error);
      });
    loading.set(id, pending);
  }
  return pending;
}

/**
 * `importer`, with the messages of `ns` (one namespace or several) loaded
 * alongside: the loader every lazy surface goes through.
 */
export function lazyWithMessages<T>(
  ns: string | readonly string[],
  importer: () => Promise<T>,
): () => Promise<T> {
  const names = typeof ns === "string" ? [ns] : ns;
  return () =>
    Promise.all([importer(), ...names.map(loadMessages)]).then(
      ([module]) => module,
    );
}
