import { type Rng, seededRng } from "./comment-fuzz-ops";

/**
 * Seeded paste text for timing fuzz tests of anything that scans pasted
 * text: Tiptap's paste rules (`PasteRuleBudget`) and the Markdown paste
 * rule. The tokens are the inline syntax those scanners try to pair
 * (emphasis, code, strike, highlight, links, HTML, tables, task items), so
 * random runs of them are mostly unmatched delimiters, the slow case.
 */
export const PASTE_FUZZ_TOKENS = [
  "*",
  "**",
  "_",
  "__",
  "`",
  "~~",
  "==",
  "[",
  "](",
  ")",
  "<",
  "<u>",
  "|",
  "- [ ] ",
  "https://a.b/",
  "a",
  "word",
  " ",
  " ",
  " ",
  "\n",
] as const;

/** Fixed seeds, so a failure names a text that replays. */
export const PASTE_FUZZ_SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

/** `size` characters of random tokens from `tokens`. */
export function pasteFuzzText(
  rng: Rng,
  size: number,
  tokens: readonly string[] = PASTE_FUZZ_TOKENS,
): string {
  const parts: string[] = [];
  let length = 0;
  while (length < size) {
    const token = tokens[Math.floor(rng() * tokens.length)];
    parts.push(token);
    length += token.length;
  }
  return parts.join("").slice(0, size);
}

/** The text for `seed`: `pasteFuzzText(seededRng(seed), size, tokens)`. */
export function seededPasteText(
  seed: number,
  size: number,
  tokens?: readonly string[],
): string {
  return pasteFuzzText(seededRng(seed), size, tokens);
}
