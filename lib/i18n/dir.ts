/**
 * The eager locale facts `t-core.ts` needs (languages design §3.2, §4.1):
 * the source language and the direction of a locale. Kept apart from
 * `locale.ts` (matching, native names, the pseudo-locale flag), which only
 * lazy chunks import, so the editor chunk pays for this file alone.
 */

/** English is the source language: messages are written in code. */
export const SOURCE_LOCALE = "en";

export type TextDirection = "ltr" | "rtl";

/**
 * Scripts written right to left: Arabic (and its Nastaliq form, which
 * `ur` and `ks` maximize to), Hebrew, Thaana, Syriac, N'Ko, Adlam and
 * Hanifi Rohingya.
 */
const RTL_SCRIPT = /^(Arab|Aran|Hebr|Thaa|Syrc|Nkoo|Adlm|Rohg)$/;

/**
 * The interface direction for a locale, from its likely script, so a tag
 * like `ku-Arab` or `pa-Arab` is `rtl` while `ku` stays `ltr` (`ar-XB` is
 * Arabic, so `rtl`). A malformed tag is `ltr`.
 */
export function dirOf(locale: string): TextDirection {
  try {
    const { script } = new Intl.Locale(locale).maximize();
    return RTL_SCRIPT.test(script ?? "") ? "rtl" : "ltr";
  } catch {
    return "ltr";
  }
}

/** Letters of the scripts in `RTL_SCRIPT`. */
const RTL_LETTER =
  /[\p{sc=Arab}\p{sc=Hebr}\p{sc=Thaa}\p{sc=Syrc}\p{sc=Nkoo}\p{sc=Adlm}\p{sc=Rohg}]/u;

/**
 * The direction `dir="auto"` gives a text (its first letter decides,
 * close to the first strong character of HTML's rule), or null when it
 * has no letter. Document blocks use it (P2.13): an empty block after a
 * Persian one, pasted `dir` values, and the alignment a block shows.
 */
export function textDir(text: string): TextDirection | null {
  const letter = firstLetter(text);
  return letter ? (RTL_LETTER.test(letter) ? "rtl" : "ltr") : null;
}

/** A text's first letter (what decides its direction), or null. */
export const firstLetter = (text: string): string | null =>
  /\p{L}/u.exec(text)?.[0] ?? null;
