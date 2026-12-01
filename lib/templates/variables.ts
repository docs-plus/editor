/**
 * Template variables (onboarding design §3.7, TM1): exactly `{{date}}`,
 * `{{date:iso}}` and `{{time}}`, filled once when a document is made from a
 * template. Any other `{{…}}` stays as typed. Code is left alone: code
 * blocks and inline code keep their braces. Pure.
 */
import type { JSONContent } from "@tiptap/core";

const VARIABLE = /\{\{(date|date:iso|time)\}\}/g;

/** The three values for `now`, in the reader's locale. */
export function variableValues(
  now: Date,
  locale?: string,
): Record<"date" | "date:iso" | "time", string> {
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(now),
    "date:iso": `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(now),
  };
}

/** `text` with the three variables filled. */
export function fillText(text: string, values: Record<string, string>): string {
  return text.replace(VARIABLE, (_match, name: string) => values[name]);
}

const isCodeText = (node: JSONContent) =>
  node.marks?.some((mark) => mark.type === "inlineCode") ?? false;

/**
 * A copy of `doc` ready to be a new document (§3.5 steps 3–4): heading
 * ids removed, so the outline gives the new document its own, and the
 * variables filled in every text node outside code.
 */
export function instantiateTemplate(
  doc: JSONContent,
  now: Date,
  locale?: string,
): JSONContent {
  const values = variableValues(now, locale);
  const visit = (node: JSONContent, inCode: boolean): JSONContent => {
    const next: JSONContent = { ...node };
    if (node.type === "heading" && node.attrs) {
      const { id: _id, "data-toc-id": _toc, ...attrs } = node.attrs;
      next.attrs = attrs;
    }
    if (node.type === "text" && node.text && !inCode && !isCodeText(node))
      next.text = fillText(node.text, values);
    if (node.content) {
      const code = inCode || node.type === "codeBlock";
      next.content = node.content.map((child) => visit(child, code));
    }
    return next;
  };
  return visit(doc, false);
}

/** The template's title (its first heading's text). */
export function titleOf(doc: JSONContent): string {
  const first = doc.content?.[0];
  return (first?.content ?? [])
    .map((child) => child.text ?? "")
    .join("")
    .trim();
}
