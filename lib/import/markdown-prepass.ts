/**
 * The import engine's Markdown pre-pass (onboarding design §4.2): the app
 * conventions GFM doesn't parse, rewritten in the text before
 * `@tiptap/markdown` sees it, outside fenced code and code spans.
 *
 * - **Footnotes** (`[^1]` and `[^1]: text`): definitions are lifted out
 *   (marked would read them as link definitions and drop them); each
 *   reference becomes a superscript number, and a **Notes** section (H2)
 *   with a numbered list ends the document. There is no footnote node.
 * - **Highlights** (`==text==`) become the highlight mark.
 * - **Callouts** (Obsidian `> [!note] Title`) stay blockquotes whose first
 *   line is the bold title ("Note: Title").
 * - **Links between notes** (`[[Note]]`, `[[Note|Alias]]`, `![[Note]]`,
 *   `[t](Other.md)`) stay literal text and are counted; LK5 links them
 *   later. Image embeds (`![[x.png]]`) become image references the engine
 *   resolves inside the import set.
 * - **Inline tags** (`#tag`, `#a/b`) are collected; their text stays.
 *
 * Marks can't be written in Markdown the parser reads, so highlights and
 * footnote numbers travel as private-use sentinels that
 * {@link applyImportMarks} turns into marks on the parsed JSON (after the
 * renderer has spliced in any HTML, which may carry them too).
 */
import type { JSONContent } from "@tiptap/core";

import { IMAGE_EXTENSIONS } from "./manifest";

export const HIGHLIGHT_OPEN = "\uE000";
export const HIGHLIGHT_CLOSE = "\uE001";
export const NOTE_OPEN = "\uE002";
export const NOTE_CLOSE = "\uE003";
/** A placeholder paragraph for an HTML fragment: open, index, close. */
export const HTML_OPEN = "\uE004";
export const HTML_CLOSE = "\uE005";
const SENTINELS = /[\uE000-\uE005]/g;
const HAS_SENTINEL = /[\uE000-\uE005]/;

/** The scheme an `![[image]]` embed is rewritten to; never stored. */
export const EMBED_SCHEME = "tinydocy-embed:";

export type PrepassResult = {
  text: string;
  /** `[[…]]`, `![[note]]` and links to local files, kept as text. */
  noteLinks: number;
  /** The first one, as written, for the report. */
  noteLinkExample: string | null;
  footnotes: number;
  callouts: number;
  /** Inline `#tags` in order of first use, without `#`. */
  tags: string[];
};

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const FOOTNOTE_DEF = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/;
const CALLOUT = /^( {0,3}>[ \t]?)\[!([A-Za-z][\w-]*)\][+-]?[ \t]*(.*)$/;
/** Code spans: a run of backticks, then the same run (CommonMark). */
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
const WIKILINK = /(!?)\[\[([^\]\n]+)\]\]/g;
const FOOTNOTE_REF = /\[\^([^\]\s]+)\]/g;
const HIGHLIGHT = /==(?=\S)(.+?)(?<=\S)==/g;
/** `[t](target)` or `[t](<target>)`, not an image. */
const LOCAL_LINK =
  /(?<![!\\])\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\)/g;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const INLINE_TAG = /(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
const ESCAPE = /[\\`*_{}[\]()#+\-.!|<>~=]/g;

const IMAGE_EXT = new Set(IMAGE_EXTENSIONS);

function escapeMarkdown(text: string): string {
  return text.replace(ESCAPE, "\\$&");
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Runs `transform` on the parts of `line` outside code spans. */
function outsideCode(line: string, transform: (text: string) => string) {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(CODE_SPAN)) {
    out += transform(line.slice(last, match.index));
    out += match[0];
    last = (match.index ?? 0) + match[0].length;
  }
  return out + transform(line.slice(last));
}

/**
 * Rewrites a Markdown body for the parser. `text` is the body without its
 * front matter. Never throws.
 */
export function prepassMarkdown(input: string): PrepassResult {
  const lines = input
    .replace(/\r\n?/g, "\n")
    .replace(SENTINELS, "")
    .split("\n");
  const result: PrepassResult = {
    text: "",
    noteLinks: 0,
    noteLinkExample: null,
    footnotes: 0,
    callouts: 0,
    tags: [],
  };
  const tagKeys = new Set<string>();

  // Pass 1: lift footnote definitions out (with indented continuations).
  const definitions = new Map<string, string>();
  const kept: { line: string; code: boolean }[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const opener = FENCE.exec(line)?.[1];
    if (fence) {
      kept.push({ line, code: true });
      if (opener && opener[0] === fence[0] && opener.length >= fence.length)
        fence = null;
      continue;
    }
    if (opener) {
      fence = opener;
      kept.push({ line, code: true });
      continue;
    }
    const def = FOOTNOTE_DEF.exec(line);
    if (def) {
      const parts = [def[2].trim()];
      while (i + 1 < lines.length && /^( {2,}|\t)\S/.test(lines[i + 1])) {
        i += 1;
        parts.push(lines[i].trim());
      }
      if (!definitions.has(def[1]))
        definitions.set(def[1], parts.filter(Boolean).join(" "));
      // No run of blank lines is left where the definition was.
      const previous = kept.at(-1);
      if (
        (!previous || previous.line.trim() === "") &&
        lines[i + 1]?.trim() === ""
      )
        i += 1;
      continue;
    }
    kept.push({ line, code: false });
  }

  // Pass 2: inline rewrites outside code.
  const numbers = new Map<string, number>();
  const noteLink = (written: string) => {
    result.noteLinks += 1;
    result.noteLinkExample ??= written.slice(0, 80);
  };
  const inline = (text: string): string =>
    text
      .replace(WIKILINK, (written, bang: string, inner: string) => {
        const target = inner.split("|")[0].trim();
        const ext = target.slice(target.lastIndexOf(".") + 1).toLowerCase();
        if (bang && target.includes(".") && IMAGE_EXT.has(ext)) {
          return `![](<${EMBED_SCHEME}${encodeURIComponent(target)}>)`;
        }
        noteLink(written);
        return escapeMarkdown(written);
      })
      .replace(LOCAL_LINK, (written, _label: string, rawTarget: string) => {
        const target = rawTarget.replace(/^<|>$/g, "");
        if (SCHEME.test(target) || target.startsWith("#")) return written;
        noteLink(written);
        return escapeMarkdown(written);
      })
      .replace(FOOTNOTE_REF, (written, id: string) => {
        if (!definitions.has(id)) return written;
        let n = numbers.get(id);
        if (n === undefined) {
          n = numbers.size + 1;
          numbers.set(id, n);
        }
        return `${NOTE_OPEN}${n}${NOTE_CLOSE}`;
      })
      .replace(
        HIGHLIGHT,
        (_m, inner: string) => `${HIGHLIGHT_OPEN}${inner}${HIGHLIGHT_CLOSE}`,
      )
      .replace(INLINE_TAG, (written, _lead: string, tag: string) => {
        const clean = tag.replace(/[/-]+$/, "");
        if (/^[\p{N}_/-]+$/u.test(clean)) return written;
        const key = clean.toLocaleLowerCase();
        if (!tagKeys.has(key)) {
          tagKeys.add(key);
          result.tags.push(clean);
        }
        return written;
      });

  const out: string[] = [];
  for (const { line, code } of kept) {
    if (code) {
      out.push(line);
      continue;
    }
    const callout = CALLOUT.exec(line);
    if (callout) {
      result.callouts += 1;
      const [, quote, type, title] = callout;
      const heading = title.trim()
        ? `${capitalise(type)}: ${title.trim()}`
        : capitalise(type);
      // The title is a paragraph of its own; the body follows it.
      out.push(`${quote}**${outsideCode(heading, inline)}**`, quote.trimEnd());
      continue;
    }
    // A heading line's leading `#` run is not a tag.
    const heading = /^ {0,3}#{1,6}(?=\s|$)/.exec(line)?.[0] ?? "";
    out.push(heading + outsideCode(line.slice(heading.length), inline));
  }

  // The Notes section: referenced notes in order, then unreferenced ones.
  const ordered = [...numbers.keys()];
  for (const id of definitions.keys()) if (!numbers.has(id)) ordered.push(id);
  if (ordered.length > 0) {
    result.footnotes = ordered.length;
    const items = ordered.map(
      (id, i) =>
        `${i + 1}. ${outsideCode(definitions.get(id) ?? "", inline) || "\u200B"}`,
    );
    out.push("", "## Notes", "", ...items, "");
  }
  result.text = out.join("\n");
  return result;
}

function textOf(node: JSONContent): string {
  return node.text ?? "";
}

type Marks = NonNullable<JSONContent["marks"]>;

/**
 * Splits text nodes on the sentinels and gives each run its marks. The
 * state carries across nodes, so `==a **b**==` highlights both.
 */
function markInline(content: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  let highlight = false;
  let note = false;
  const push = (child: JSONContent, text: string) => {
    if (!text) return;
    const marks: Marks = [...(child.marks ?? [])];
    if (highlight && !marks.some((m) => m.type === "highlight"))
      marks.push({ type: "highlight" });
    if (note && !marks.some((m) => m.type === "superscript"))
      marks.push({ type: "superscript" });
    const { marks: _old, ...rest } = child;
    out.push(marks.length ? { ...rest, text, marks } : { ...rest, text });
  };
  for (const child of content) {
    if (child.type !== "text") {
      out.push(child);
      continue;
    }
    const text = textOf(child);
    if (!HAS_SENTINEL.test(text)) {
      push(child, text);
      continue;
    }
    let run = "";
    for (const char of text) {
      if (char === HIGHLIGHT_OPEN || char === HIGHLIGHT_CLOSE) {
        push(child, run);
        run = "";
        highlight = char === HIGHLIGHT_OPEN;
      } else if (char === NOTE_OPEN || char === NOTE_CLOSE) {
        push(child, run);
        run = "";
        note = char === NOTE_OPEN;
      } else if (char !== HTML_OPEN && char !== HTML_CLOSE) {
        // A placeholder that wasn't spliced is never stored.
        run += char;
      }
    }
    push(child, run);
  }
  return out;
}

/**
 * Turns the pre-pass sentinels into highlight and superscript marks, in
 * every textblock. Code blocks keep their text as written (the pre-pass
 * never writes sentinels into fences).
 */
export function applyImportMarks(node: JSONContent): JSONContent {
  if (!node.content) return node;
  if (node.type === "codeBlock") return node;
  const inline = node.content.some(
    (child) => child.type === "text" || child.type === "hardBreak",
  );
  return {
    ...node,
    content: inline
      ? markInline(node.content)
      : node.content.map(applyImportMarks),
  };
}
