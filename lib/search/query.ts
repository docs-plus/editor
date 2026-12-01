/**
 * Query operators for metadata search (search-linking §3.3, shared by Quick
 * Open and the list filter):
 *
 * | Input | Meaning |
 * |---|---|
 * | `budget plan` | every word, each as a prefix, in titles, tags or folder names |
 * | `tag:finance`, `tag:"two words"` | has this tag |
 * | `in:Drafts`, `in:"Work/Q4"` | in this folder or below it |
 * | `in:trash` | include Trash (quoted, `in:"trash"` is a folder named trash) |
 *
 * Unknown operators (`foo:bar`) and operators with nothing after the colon
 * are plain text. Quotes around plain words are dropped (no phrases in v1),
 * and a value never holds one.
 * The parser never throws, and it builds no SQL: the result is a filter
 * over the index snapshot. `is:live` joins with the Live milestone, when
 * the index knows which documents are live.
 */
import { queryTerms } from "./match";
import { normalizeSearchText } from "./normalize";

export type QueryOperator =
  | { readonly kind: "tag"; readonly value: string }
  /**
   * The folder names on the path, as written: a chip picked from the
   * folder list keeps a name with "/" or quotes whole.
   */
  | { readonly kind: "in"; readonly segments: readonly string[] }
  | { readonly kind: "trash" };

export interface QueryToken {
  /** Offsets in the input, `[start, end)`. */
  readonly start: number;
  readonly end: number;
  /** Set when the token is an operator; plain text otherwise. */
  readonly operator: QueryOperator | null;
}

export interface ParsedQuery {
  /** The plain words, operators removed (unknown operators stay). */
  readonly text: string;
  /** `text` normalized and split into terms (§3.2). */
  readonly terms: readonly string[];
  readonly operators: readonly QueryOperator[];
}

const OPERATOR_NAME = /^(tag|in):/i;
const SPACE = /\s/u;

const normalizedName = (name: string) => normalizeSearchText(name).trim();

/** The folder names of a typed `in:` path ("Work/Q4"), empty ones dropped. */
export function folderSegments(value: string): string[] {
  return value
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => normalizedName(segment).length > 0);
}

function toOperator(
  name: string,
  raw: string,
  quoted: boolean,
): QueryOperator | null {
  // A value can't hold a quote: `tag:a"b` is the tag `ab`.
  const value = raw.replaceAll('"', "");
  if (name === "tag") {
    return normalizeSearchText(value).trim() ? { kind: "tag", value } : null;
  }
  if (!quoted && normalizeSearchText(value) === "trash") {
    return { kind: "trash" };
  }
  const segments = folderSegments(value);
  return segments.length > 0 ? { kind: "in", segments } : null;
}

function wordEnd(input: string, from: number): number {
  let at = from;
  while (at < input.length && !SPACE.test(input[at])) at++;
  return at;
}

/** The input split into words and operators, with their offsets. */
export function tokenizeQuery(input: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  let at = 0;
  while (at < input.length) {
    if (SPACE.test(input[at])) {
      at++;
      continue;
    }
    const start = at;
    const name = OPERATOR_NAME.exec(input.slice(at, at + 4))?.[1];
    if (name) {
      const valueStart = at + name.length + 1;
      let value: string;
      let end: number;
      const quoted = input[valueStart] === '"';
      if (quoted) {
        const close = input.indexOf('"', valueStart + 1);
        end = close < 0 ? input.length : close + 1;
        value = input.slice(valueStart + 1, close < 0 ? input.length : close);
      } else {
        end = wordEnd(input, valueStart);
        value = input.slice(valueStart, end);
      }
      const operator = toOperator(name.toLowerCase(), value, quoted);
      if (operator) {
        tokens.push({ start, end, operator });
        at = end;
        continue;
      }
    }
    at = wordEnd(input, at);
    tokens.push({ start, end: at, operator: null });
  }
  return tokens;
}

export function parseQuery(input: string): ParsedQuery {
  const operators: QueryOperator[] = [];
  const words: string[] = [];
  for (const token of tokenizeQuery(input)) {
    if (token.operator) operators.push(token.operator);
    else words.push(input.slice(token.start, token.end));
  }
  const text = words.join(" ");
  return { text, terms: queryTerms(text.replaceAll('"', " ")), operators };
}

/** The operator as it is typed: `tag:finance`, `in:"Work/Q4"`, `in:trash`. */
export function formatOperator(operator: QueryOperator): string {
  if (operator.kind === "trash") return "in:trash";
  const value =
    operator.kind === "tag" ? operator.value : operator.segments.join("/");
  const quote =
    SPACE.test(value) ||
    (operator.kind === "in" && normalizeSearchText(value) === "trash");
  return `${operator.kind}:${quote ? `"${value}"` : value}`;
}

/** True when `path` holds `segments` as a run: "in this folder or below". */
function hasRun(path: readonly string[], segments: readonly string[]) {
  for (let at = 0; at + segments.length <= path.length; at++) {
    if (segments.every((segment, k) => path[at + k] === segment)) return true;
  }
  return false;
}

export interface CompiledQuery {
  readonly terms: readonly string[];
  /** `in:trash`: Trash joins the results. */
  readonly includeTrash: boolean;
  /** A `tag:` or `in:` filter narrows the results. */
  readonly narrowed: boolean;
  /**
   * Whether a document passes the filters, given its tags' and folders'
   * normalized names (folders from the root).
   */
  accepts(tagNames: readonly string[], folderNames: readonly string[]): boolean;
}

export function compileQuery(input: string | ParsedQuery): CompiledQuery {
  const parsed = typeof input === "string" ? parseQuery(input) : input;
  const tags: string[] = [];
  const folders: string[][] = [];
  let includeTrash = false;
  for (const operator of parsed.operators) {
    if (operator.kind === "trash") includeTrash = true;
    else if (operator.kind === "tag") tags.push(normalizedName(operator.value));
    else folders.push(operator.segments.map(normalizedName));
  }
  return {
    terms: parsed.terms,
    includeTrash,
    narrowed: tags.length > 0 || folders.length > 0,
    accepts: (tagNames, folderNames) =>
      tags.every((tag) => tagNames.includes(tag)) &&
      folders.every((segments) => hasRun(folderNames, segments)),
  };
}

/**
 * Operators the user finished typing (a space after them), moved out of
 * `text` so a field can show them as chips (§3.6). The last word stays
 * while it is still being typed.
 */
export function takeOperators(text: string): {
  operators: QueryOperator[];
  text: string;
} {
  const operators: QueryOperator[] = [];
  let rest = "";
  let at = 0;
  for (const token of tokenizeQuery(text)) {
    if (!token.operator || token.end >= text.length) continue;
    operators.push(token.operator);
    rest += text.slice(at, token.start);
    // Its space goes too, so "tag:a b" leaves "b" (and 'tag:"a"b' keeps b).
    at = token.end + (SPACE.test(text[token.end]) ? 1 : 0);
  }
  return operators.length === 0
    ? { operators, text }
    : { operators, text: rest + text.slice(at) };
}

export interface PendingOperator {
  readonly kind: "tag" | "in";
  /** What follows the colon so far, quote dropped. */
  readonly prefix: string;
  /** Where the operator starts in the text. */
  readonly start: number;
}

/** The `tag:` or `in:` being typed at the end of `text`, for autocomplete. */
export function pendingOperator(text: string): PendingOperator | null {
  const last = /(?:^|\s)((tag|in):("?)([^\s"]*))$/i.exec(text);
  if (!last) return null;
  return {
    kind: last[2].toLowerCase() as "tag" | "in",
    prefix: last[4],
    start: text.length - last[1].length,
  };
}
