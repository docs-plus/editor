/**
 * The Markdown pre-pass's inline patterns as linear scans (review of
 * #359). As regexes (`\[\[([^\]\n]+)\]\]`, `==(?=\S)(.+?)(?<=\S)==` and
 * the like) each start position scanned on to the next `]` or `==`, so one
 * long line of `[` or `==a ` took minutes. Each scanner here finds the
 * same matches the regex did (`inline-scan.test.ts` checks them against
 * it), moving past every position once. Lines never hold `\n`.
 */

const isSpace = (char: string | undefined) =>
  char !== undefined && /\s/.test(char);

/**
 * Code spans: a run of backticks up to the next run of the same length
 * (CommonMark), as `[start, end)` pairs in order.
 */
export function codeSpans(line: string): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = line.indexOf("`"); i !== -1; ) {
    let end = i;
    while (line[end] === "`") end += 1;
    runs.push([i, end]);
    i = line.indexOf("`", end);
  }
  // For each run, the next run of the same length.
  const nextSame = new Array<number>(runs.length).fill(-1);
  const seen = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r -= 1) {
    const length = runs[r][1] - runs[r][0];
    nextSame[r] = seen.get(length) ?? -1;
    seen.set(length, r);
  }
  const spans: [number, number][] = [];
  for (let r = 0; r < runs.length; ) {
    const close = nextSame[r];
    if (close === -1) {
      r += 1;
      continue;
    }
    spans.push([runs[r][0], runs[close][1]]);
    r = close + 1;
  }
  return spans;
}

/** `(!?)\[\[([^\]\n]+)\]\]`: `![[target]]` or `[[target]]`. */
export function replaceWikilinks(
  text: string,
  replace: (written: string, bang: string, inner: string) => string,
): string {
  let out = "";
  let last = 0;
  for (let s = text.indexOf("[["); s !== -1; ) {
    const close = text.indexOf("]", s + 2);
    if (close === -1) break;
    if (close > s + 2 && text[close + 1] === "]") {
      const start = s > last && text[s - 1] === "!" ? s - 1 : s;
      out += text.slice(last, start);
      out += replace(
        text.slice(start, close + 2),
        start < s ? "!" : "",
        text.slice(s + 2, close),
      );
      last = close + 2;
      s = text.indexOf("[[", last);
    } else {
      // Every start before `close` reaches the same `]`, and fails the same way.
      s = text.indexOf("[[", Math.max(s + 1, close));
    }
  }
  return out + text.slice(last);
}

/**
 * `(<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\)` from `at`: where the target and
 * the whole tail end, or null. The `<…>` form is tried first, as the
 * regex's alternation does.
 */
function linkTail(text: string, at: number): [number, number] | null {
  const close = (from: number): number => {
    if (text[from] === ")") return from + 1;
    let i = from;
    while (isSpace(text[i])) i += 1;
    if (i === from || text[i] !== '"') return -1;
    const quote = text.indexOf('"', i + 1);
    return quote !== -1 && text[quote + 1] === ")" ? quote + 2 : -1;
  };
  if (text[at] === "<") {
    const end = text.indexOf(">", at + 1);
    if (end > at + 1) {
      const matched = close(end + 1);
      if (matched !== -1) return [end + 1, matched];
    }
  }
  let i = at;
  while (i < text.length && text[i] !== ")" && !isSpace(text[i])) i += 1;
  const matched = i > at ? close(i) : -1;
  return matched === -1 ? null : [i, matched];
}

/**
 * `(?<![!\\])\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\)`: a
 * link, not an image, with its target as written (`<…>` kept).
 */
export function replaceLocalLinks(
  text: string,
  replace: (written: string, label: string, target: string) => string,
): string {
  let out = "";
  let last = 0;
  // A `]` and what follows it is the same for every `[` before it.
  let tailFor = -1;
  let tail: [number, number] | null = null;
  for (let s = text.indexOf("["); s !== -1; ) {
    const close = text.indexOf("]", s + 1);
    if (close === -1) break;
    if (text[s - 1] === "!" || text[s - 1] === "\\") {
      s = text.indexOf("[", s + 1);
      continue;
    }
    if (tailFor !== close) {
      tailFor = close;
      tail = text[close + 1] === "(" ? linkTail(text, close + 2) : null;
    }
    if (!tail) {
      s = text.indexOf("[", close);
      continue;
    }
    const [targetEnd, end] = tail;
    out += text.slice(last, s);
    out += replace(
      text.slice(s, end),
      text.slice(s + 1, close),
      text.slice(close + 2, targetEnd),
    );
    last = end;
    s = text.indexOf("[", last);
  }
  return out + text.slice(last);
}

/** `\[\^([^\]\s]+)\]`: a footnote reference. */
export function replaceFootnoteRefs(
  text: string,
  replace: (written: string, id: string) => string,
): string {
  let out = "";
  let last = 0;
  for (let s = text.indexOf("[^"); s !== -1; ) {
    let end = s + 2;
    while (end < text.length && text[end] !== "]" && !isSpace(text[end]))
      end += 1;
    if (end > s + 2 && text[end] === "]") {
      out += text.slice(last, s);
      out += replace(text.slice(s, end + 1), text.slice(s + 2, end));
      last = end + 1;
      s = text.indexOf("[^", last);
    } else {
      // Every start before `end` stops at the same character.
      s = text.indexOf("[^", Math.max(s + 1, end));
    }
  }
  return out + text.slice(last);
}

/**
 * `==(?=\S)(.+?)(?<=\S)==`: a highlight. `.` stops at U+2028 and U+2029,
 * so each piece between them is scanned alone.
 */
export function replaceHighlights(
  text: string,
  replace: (written: string, inner: string) => string,
): string {
  if (/[\u2028\u2029]/.test(text))
    return text
      .split(/([\u2028\u2029])/)
      .map((piece) =>
        /^[\u2028\u2029]$/.test(piece)
          ? piece
          : replaceHighlights(piece, replace),
      )
      .join("");
  let out = "";
  let last = 0;
  // The first closing `==` (after a non-space) at or past a position.
  let closer = -1;
  const closerFrom = (from: number): number => {
    if (closer >= from) return closer;
    closer = text.indexOf("==", from);
    while (closer !== -1 && isSpace(text[closer - 1]))
      closer = text.indexOf("==", closer + 1);
    return closer;
  };
  for (let s = text.indexOf("=="); s !== -1; ) {
    if (s + 2 >= text.length || isSpace(text[s + 2])) {
      s = text.indexOf("==", s + 1);
      continue;
    }
    const c = closerFrom(s + 3);
    // No closer past here means none past any later start either.
    if (c === -1) break;
    out += text.slice(last, s);
    out += replace(text.slice(s, c + 2), text.slice(s + 2, c));
    last = c + 2;
    s = text.indexOf("==", last);
  }
  return out + text.slice(last);
}
