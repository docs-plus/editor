/**
 * Builds the pseudo-locales from the English catalogs (languages design
 * §3.12): `bun run i18n:pseudo` writes `locales/pseudo/<locale>/<ns>.json`
 * (ignored by git; dev, CI and preview builds only, behind
 * `NEXT_PUBLIC_PSEUDO_LOCALES=1`).
 *
 * - `en-XA`: every letter accented, about 40 % longer, inside ⟦ ⟧. Chrome
 *   text without ⟦ ⟧ is a hard-coded string; clipped text is truncation.
 * - `ar-XB`: each text run reversed inside RLO…PDF, so it reads as English
 *   but lays out right to left and finds mirroring bugs.
 *
 * Only text runs change: placeholders, ICU syntax and tags stay intact.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PSEUDO_LOCALE_IDS, pseudoMessage } from "@/lib/i18n/pseudo";
import {
  LOCALES_DIR,
  PSEUDO_DIR,
  readLocale,
  SOURCE_LOCALE_DIR,
  serializeCatalog,
} from "@/scripts/i18n/catalog";

/** Writes every pseudo-locale catalog from `locales/en`. */
export function writePseudo(root: string): void {
  const english = readLocale(root, SOURCE_LOCALE_DIR);
  const base = join(root, LOCALES_DIR, PSEUDO_DIR);
  rmSync(base, { recursive: true, force: true });
  for (const locale of PSEUDO_LOCALE_IDS) {
    mkdirSync(join(base, locale), { recursive: true });
    for (const [ns, catalog] of english) {
      const out = Object.fromEntries(
        Object.entries(catalog).map(([key, message]) => [
          key,
          pseudoMessage(String(message), locale),
        ]),
      );
      writeFileSync(join(base, locale, `${ns}.json`), serializeCatalog(out));
    }
  }
}

if (import.meta.main) {
  writePseudo(join(import.meta.dir, "..", ".."));
  console.log(`locales/pseudo: ${PSEUDO_LOCALE_IDS.join(", ")}`);
}
