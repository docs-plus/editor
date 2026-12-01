/**
 * The image references a Markdown text makes, found in one linear pass
 * (IM1 preflight, §5.2 "28 images used by them"). It runs on the window's
 * thread before the person confirms, so it must stay linear on any input:
 * a regular expression like `!\[[^\]\n]*\]\(` re-scans the rest of the
 * line from every `![`, which is quadratic on a line of `![[![[…` (80,000
 * characters took 1.4 s; review of #359).
 *
 * Each search for the next `]`, `)`, `]]` or newline is remembered while
 * the scan moves forward, so no character is searched past twice.
 */
import { entryKindOf } from "./manifest";
import { EMBED_SCHEME } from "./markdown-prepass";

/** Longest alt text or embed name read; past it the reference is skipped. */
const MAX_REF_CHARS = 1024;

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** `text.indexOf(needle, from)` for forward-moving `from`, remembered. */
function finder(text: string, needle: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found === -1 || (found >= from && found !== -2)) return found;
    found = text.indexOf(needle, from);
    return found;
  };
}

/** A local image source: a relative path (no scheme, not `//host`). */
function isLocal(src: string): boolean {
  return src !== "" && !SCHEME.test(src) && !src.startsWith("//");
}

export function imageRefsOf(text: string): string[] {
  const refs: string[] = [];
  const nextOpen = finder(text, "![");
  const nextClose = finder(text, "]");
  const nextEmbedClose = finder(text, "]]");
  const nextParen = finder(text, ")");
  const nextLine = finder(text, "\n");
  /** The end of the line `from` is on (or the text). */
  const lineEnd = (from: number) => {
    const at = nextLine(from);
    return at === -1 ? text.length : at;
  };
  let at = nextOpen(0);
  while (at !== -1) {
    let resume = at + 2;
    const end = lineEnd(at);
    if (text[at + 2] === "[") {
      // `![[name]]` or `![[name|size]]`
      const close = nextEmbedClose(at + 3);
      if (close !== -1 && close < end && close - at <= MAX_REF_CHARS) {
        const target = text
          .slice(at + 3, close)
          .split("|")[0]
          .trim();
        if (entryKindOf(target) === "image")
          refs.push(`${EMBED_SCHEME}${encodeURIComponent(target)}`);
        resume = close + 2;
      }
    } else {
      // `![alt](target "title")`
      const close = nextClose(at + 2);
      if (
        close !== -1 &&
        close < end &&
        close - at <= MAX_REF_CHARS &&
        text[close + 1] === "("
      ) {
        const paren = nextParen(close + 2);
        if (paren !== -1 && paren < end && paren - close <= MAX_REF_CHARS) {
          const inner = text.slice(close + 2, paren).trim();
          const src = inner.startsWith("<")
            ? inner.slice(
                1,
                inner.indexOf(">") === -1 ? undefined : inner.indexOf(">"),
              )
            : inner.split(/\s/)[0];
          if (isLocal(src)) refs.push(src);
          resume = paren + 1;
        }
      }
    }
    at = nextOpen(resume);
  }
  return refs;
}
