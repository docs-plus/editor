/**
 * The `/download` screenshots (brand design §3.4, §4.7, B8): PNG masters
 * at 2× in light and dark, `<id>-light.png` and `<id>-dark.png`, written by
 * `bun scripts/capture-marketing.ts` from the desktop app with fictional
 * sample documents. `_media` is a private folder: nothing here is a route,
 * and nothing serves these files until OB4's `/download` imports them
 * through `next/image` (AVIF/WebP, each under 300 KB delivered) in
 * `<picture>` pairs with `prefers-color-scheme`.
 *
 * Captions live in the page's HTML, never in the images; `alt` says what a
 * shot shows (§4.7).
 */
export type MarketingShot = {
  id: string;
  /** Brand design §4.7's shot number. */
  number: number;
  alt: string;
};

export const MARKETING_SHOTS: readonly MarketingShot[] = [
  {
    id: "library-document",
    number: 1,
    alt: "The TinyDocy window: the Library sidebar with three documents and two tags, and a document titled “Trip plan” with its outline beside it.",
  },
  {
    id: "outline-fold",
    number: 2,
    alt: "The “Trip plan” document with its “Day by day” section folded, in the outline and on the page.",
  },
  {
    id: "quick-open",
    number: 5,
    alt: "Quick Open over the Library: typing “gar” finds the document “Garden notes”.",
  },
  {
    id: "settings-page",
    number: 4,
    alt: "Settings › Page: page style, text size, page width and font.",
  },
];

/**
 * Not captured by the script (§4.7): shot 1's per-OS hero with its native
 * window frame (the owner, on real machines), shot 3 (the first-run sheet,
 * OB1, not built yet) and shot 6 (the share dialog, the Live milestone).
 * `library-document` is the frameless stand-in for shot 1 until then.
 */
export const PENDING_SHOTS = [
  "1: per-OS hero with the native frame (owner, real machines)",
  "3: first-run sheet with the privacy sentence (waits for OB1)",
  "6: share dialog (waits for the Live milestone)",
] as const;
