/**
 * The first Alt+/ on a page fetches the palette's chunks (contract A7:
 * nothing loads before it), after the formatting engine the idle preload
 * may still be fetching. Under `next dev` with 12 workers that took
 * 3.8–5.5 s from the key to a focused search (measured), past the 5 s
 * default; the wait is still for the search taking focus. Gecko on a CI
 * runner (nightly 47574036583): the key handled at once, the palette's
 * chunks (1.4 MB under `next dev`) in 1.6 s, and the palette still
 * loading at 5 s. Every first open on a page goes through this wait.
 */
export const PALETTE_FIRST_OPEN_MS = 15_000;

/** Waits for the palette's search to take focus after Alt+/. */
export const paletteFocus = { timeout: PALETTE_FIRST_OPEN_MS };
